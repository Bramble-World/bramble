import { and, desc, eq, inArray, isNull, lt, min, or, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  personFacts,
  personStandingChanges,
  personStandings,
  persons,
  storylineSessions,
  users,
} from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { relationshipMeaning } from '@/lib/ai/prompts/relationship';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import {
  standingsBackfillPrompt,
  type BackfillPerson,
} from '@/lib/ai/prompts/standings-backfill.prompt';
import {
  applyDelta,
  backfillStepLimit,
  baselineFor,
  cleanText,
  isEmptyChange,
  newFacts,
  type Standing,
} from '@/lib/life/standing';
import { failureCode, unmetNames, withoutUnmet } from '@/lib/life/shown';
import type { Executor } from '../executor';
import { assembleSessionContext, assembleStorylineContext } from '../generation/context.reader';
import { contextAsOf } from '../generation/playhead';
import * as sessions from '../sessions/sessions.service';
import { failureKind, onceMoreIfTransient } from '../endings/ending.service';
import { coveredUsers } from './cast.service';
import { recordsLifeState, relationshipToSelf, type LifeStateRollout } from './life.service';

/**
 * The standings backfill: players start building life state from their current
 * story (unit 1 of the life build, PR 2).
 *
 * The consequence step records how people see the player one decision at a
 * time, from when `LIFE_STATE` covers them. The choices made before that left
 * nothing, so this reads each covered player's current story once, up to its
 * playhead, in one model call (`standings.backfill`), and starts the people in
 * it from what has already happened. Run by hand (`backfill-standings`), never
 * on a request: it never blocks or changes a story.
 *
 * - Only people nobody has recorded yet: no standing, or one still at its
 *   baseline (no change, fact, line or memory). A standing the consequence step
 *   wrote is never touched, checked again under the row's lock.
 * - Clamped like the consequence step (`applyDelta`, `cleanText`, `newFacts`),
 *   with a step limit for a whole story (`backfillStepLimit`), and filtered
 *   like the beat writer's view (`withoutUnmet`).
 * - Recorded with `source: 'backfill'` and no beat.
 * - Once per story: `storyline_sessions.standings_backfilled_at` is set in the
 *   same transaction as the writes, so a failure leaves nothing half-written
 *   and the story owed, and a second run asks the model nothing.
 */

/** How long a claimed attempt holds the story: longer than two calls of the deadline. */
export const STANDINGS_BACKFILL_LEASE_MS = 5 * 60_000;

/** One model call's deadline. The answer is a few people in words. */
const BACKFILL_DEADLINE_MS = 90_000;

/** Concurrent stories in a run: gentle on the provider and the database. */
const LANES = 3;

/**
 * Each covered player's current story, when it is owed a backfill: the session
 * they played last, ended or not, never read before. An older story is never
 * read in its place. Guests are left out (their story moves with them when they
 * sign up, and from then on it's recorded live), as are stories begun after
 * life state was already recording the player (their first `consequence`
 * change): those were recorded live from their first choice.
 */
export async function standingsBackfillOwed(
  rollout: LifeStateRollout = env.LIFE_STATE
): Promise<{ sessionId: string; userId: string }[]> {
  const covered = coveredUsers(rollout);
  if (!covered) return [];
  const latest = await db
    .selectDistinctOn([storylineSessions.userId], {
      sessionId: storylineSessions.id,
      userId: storylineSessions.userId,
      createdAt: storylineSessions.createdAt,
      backfilledAt: storylineSessions.standingsBackfilledAt,
    })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(and(covered, eq(users.isGuest, false)))
    .orderBy(storylineSessions.userId, desc(storylineSessions.lastActiveAt));

  const owed = latest.filter((s) => s.backfilledAt === null);
  if (owed.length === 0) return [];
  const live = await db
    .select({ userId: personStandingChanges.userId, since: min(personStandingChanges.createdAt) })
    .from(personStandingChanges)
    .where(
      and(
        eq(personStandingChanges.source, 'consequence'),
        inArray(
          personStandingChanges.userId,
          owed.map((s) => s.userId)
        )
      )
    )
    .groupBy(personStandingChanges.userId);
  const liveSince = new Map(live.map((row) => [row.userId, row.since]));

  return owed
    .filter((s) => {
      const since = liveSince.get(s.userId);
      return !since || s.createdAt < since;
    })
    .map(({ sessionId, userId }) => ({ sessionId, userId }));
}

/**
 * Claims this story's backfill, or false when it isn't this caller's to do:
 * read already, or claimed within the lease. One conditional UPDATE by the
 * database's clock.
 */
export async function claimStandingsBackfill(sessionId: string): Promise<boolean> {
  const leaseStart = sql`now() - make_interval(secs => ${STANDINGS_BACKFILL_LEASE_MS / 1000})`;
  const claimed = await db
    .update(storylineSessions)
    .set({ standingsBackfillAttemptedAt: sql`now()` })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        isNull(storylineSessions.standingsBackfilledAt),
        or(
          isNull(storylineSessions.standingsBackfillAttemptedAt),
          lt(storylineSessions.standingsBackfillAttemptedAt, leaseStart)
        )
      )
    )
    .returning({ id: storylineSessions.id });
  return claimed.length > 0;
}

/** What one story's backfill did, in counts: people it asked about, and recorded. */
export type StandingsBackfill = { people: number; recorded: number };

/**
 * Backfills one player's story: where the people in it stand, from what has
 * already happened. Null when it isn't this caller's to do: the player isn't
 * covered, is a guest or deleted, or the story is read already or being read.
 * A failure is logged (`standings_backfill_failed`, the session id and the
 * error's code only) and rethrown, with nothing written; the story stays owed.
 */
export async function backfillStandings(
  userId: string,
  sessionId: string,
  deps: { generator?: Generator; rollout?: LifeStateRollout } = {}
): Promise<StandingsBackfill | null> {
  if (!(await recordsLifeState(userId, deps.rollout))) return null;
  const [player] = await db
    .select({ isGuest: users.isGuest, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!player || player.isGuest || player.deletedAt !== null) return null;
  const session = await sessions.getSession(userId, sessionId);

  if (!(await claimStandingsBackfill(sessionId))) return null;

  try {
    const result = await composeBackfill(
      userId,
      sessionId,
      session,
      deps.generator ?? getGenerator()
    );
    if (result)
      console.log(JSON.stringify({ event: 'standings_backfilled', sessionId, ...result }));
    return result;
  } catch (error) {
    // The code, never the message: a generation error can carry the playthrough.
    console.warn(
      JSON.stringify({
        event: 'standings_backfill_failed',
        sessionId,
        ...failureKind(error),
        as: failureCode(error),
      })
    );
    throw error;
  }
}

/** A person to record, with the ids the write needs. */
type Candidate = BackfillPerson & { personId: string };

async function composeBackfill(
  userId: string,
  sessionId: string,
  session: { storylineId: string; playheadOrder: number },
  generator: Generator
): Promise<StandingsBackfill | null> {
  const [storyline, played] = await Promise.all([
    assembleStorylineContext(userId, session.storylineId),
    assembleSessionContext(userId, sessionId),
  ]);
  const reached = contextAsOf(storyline, session.playheadOrder);
  const answered = played.turns.filter((turn) => turn.selectedChoiceLabel !== null).length;

  // Everyone met but the reader, and only the player's own people: a story's
  // characters are, but the write never takes that on trust.
  const met = reached.characters.filter((c) => !c.isSelf);
  const own = met.length
    ? await db
        .select({ id: persons.id })
        .from(persons)
        .where(
          and(
            eq(persons.userId, userId),
            eq(persons.isSelf, false),
            inArray(
              persons.id,
              met.map((c) => c.personId)
            )
          )
        )
    : [];
  const ownIds = new Set(own.map((p) => p.id));
  const cast = met.filter((c) => ownIds.has(c.personId));
  const open = await unrecorded(
    db,
    userId,
    cast.map((c) => c.personId)
  );

  const people: Candidate[] = [];
  const seen = new Set<string>();
  for (const character of cast) {
    if (!open.has(character.personId) || seen.has(character.personId)) continue;
    seen.add(character.personId);
    people.push({
      characterId: character.id,
      personId: character.personId,
      name: character.name,
      toYou: toReader(relationshipToSelf(storyline, character.id)),
      standing:
        open.get(character.personId) ?? baselineFor(relationshipToSelf(storyline, character.id)),
    });
  }

  // Nothing chosen yet, or nobody left to record: done, without a model call.
  if (answered === 0 || people.length === 0) {
    const settled = await settle(userId, session.storylineId, sessionId, [], 0);
    return settled === null ? null : { people: 0, recorded: 0 };
  }

  const value = await onceMoreIfTransient(async () => {
    const { value } = await withDeadline(
      (signal) =>
        generator.run(
          standingsBackfillPrompt,
          {
            title: storyline.storyline.title,
            tone: storyline.storyline.tone,
            cast: cast.map((c) => ({
              characterId: c.id,
              name: c.name,
              toYou: toReader(relationshipToSelf(storyline, c.id)),
            })),
            people: people.map(({ characterId, name, toYou, standing }) => ({
              characterId,
              name,
              toYou,
              standing,
            })),
            session: played,
          },
          { signal }
        ),
      BACKFILL_DEADLINE_MS
    );
    return value;
  });

  // Each person once, by the first answer naming them; anyone not under
  // "## Record" (the reader, someone already recorded, an unknown handle) is
  // dropped. Words naming someone in the story the reader hasn't met go too.
  const character = idResolver(people.map((p) => p.characterId));
  const unmet = unmetNames(storyline.characters, reached.characters);
  const updates: Update[] = [];
  for (const entry of value.people) {
    const id = character(entry.characterId);
    const person = people.find((p) => p.characterId === id);
    if (!person || updates.some((u) => u.person.personId === person.personId)) continue;
    const words = withoutUnmet(
      {
        line: cleanText(entry.line),
        memory: cleanText(entry.memory),
        facts: newFacts(entry.facts, []),
      },
      unmet
    );
    updates.push({
      person,
      step: {
        closeness: entry.closeness ?? 0,
        trust: entry.trust ?? 0,
        tension: entry.tension ?? 0,
      },
      ...words,
    });
  }

  const recorded = await settle(userId, session.storylineId, sessionId, updates, answered);
  return recorded === null ? null : { people: people.length, recorded };
}

type Update = {
  person: Candidate;
  step: Standing;
  line: string | null;
  memory: string | null;
  facts: string[];
};

/**
 * Writes a story's backfill in one transaction, and marks it read. Null when
 * another run marked it first, with nothing written. Each person is locked in
 * id order (as the consequence step does, so the two can't deadlock) and
 * checked again under the lock: if a decision recorded them since they were
 * read, they are left alone.
 */
async function settle(
  userId: string,
  storylineId: string,
  sessionId: string,
  updates: Update[],
  answered: number
): Promise<number | null> {
  const limit = backfillStepLimit(answered);
  const ordered = [...updates].sort((a, b) => (a.person.personId < b.person.personId ? -1 : 1));

  return db.transaction(async (tx) => {
    // The real guard, before anything is written: a run whose lease ran out
    // while another finished writes nothing.
    const [mine] = await tx
      .update(storylineSessions)
      .set({ standingsBackfilledAt: sql`now()` })
      .where(
        and(eq(storylineSessions.id, sessionId), isNull(storylineSessions.standingsBackfilledAt))
      )
      .returning({ id: storylineSessions.id });
    if (!mine) return null;

    let recorded = 0;
    for (const { person, step, line, memory, facts } of ordered) {
      const inserted = await tx
        .insert(personStandings)
        .values({ userId, personId: person.personId, ...person.standing })
        .onConflictDoNothing({ target: personStandings.personId })
        .returning({ id: personStandings.id });
      const [current] = await tx
        .select()
        .from(personStandings)
        .where(
          and(eq(personStandings.personId, person.personId), eq(personStandings.userId, userId))
        )
        .for('update');
      if (!current) continue;
      if (inserted.length === 0 && !(await unrecorded(tx, userId, [person.personId])).size) {
        continue;
      }

      const { after, moved } = applyDelta(current, step, limit);
      if (isEmptyChange(moved, { line, memory, facts })) {
        // Nothing to say: leave no row behind that says they were affected.
        if (inserted.length > 0) {
          await tx.delete(personStandings).where(eq(personStandings.id, current.id));
        }
        continue;
      }

      await tx
        .update(personStandings)
        .set({
          ...after,
          ...(line !== null ? { line } : {}),
          ...(memory !== null ? { memory } : {}),
        })
        .where(eq(personStandings.id, current.id));
      await tx.insert(personStandingChanges).values({
        userId,
        personId: person.personId,
        storylineId,
        turnId: null,
        source: 'backfill',
        closenessDelta: moved.closeness,
        trustDelta: moved.trust,
        tensionDelta: moved.tension,
        closenessAfter: after.closeness,
        trustAfter: after.trust,
        tensionAfter: after.tension,
        line,
        memory,
      });
      if (facts.length > 0) {
        await tx.insert(personFacts).values(
          facts.map((content) => ({
            userId,
            personId: person.personId,
            storylineId,
            turnId: null,
            source: 'backfill' as const,
            content,
          }))
        );
      }
      recorded += 1;
    }
    return recorded;
  });
}

/**
 * Of these people, the ones nobody has recorded yet, with where they stand:
 * no standing (absent from the map's values: `undefined`), or a standing still
 * at its baseline, with no change, fact, line or memory (its scales).
 */
async function unrecorded(
  executor: Executor,
  userId: string,
  personIds: string[]
): Promise<Map<string, Standing | undefined>> {
  if (personIds.length === 0) return new Map();
  // One after another: inside the backfill's transaction these share a client.
  const rows = await executor
    .select()
    .from(personStandings)
    .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, personIds)));
  const changed = await executor
    .selectDistinct({ personId: personStandingChanges.personId })
    .from(personStandingChanges)
    .where(
      and(
        eq(personStandingChanges.userId, userId),
        inArray(personStandingChanges.personId, personIds)
      )
    );
  const known = await executor
    .selectDistinct({ personId: personFacts.personId })
    .from(personFacts)
    .where(and(eq(personFacts.userId, userId), inArray(personFacts.personId, personIds)));
  const touched = new Set([...changed, ...known].map((r) => r.personId));
  const open = new Map<string, Standing | undefined>();
  for (const personId of personIds) {
    if (touched.has(personId)) continue;
    const row = rows.find((r) => r.personId === personId);
    if (!row) {
      open.set(personId, undefined);
      continue;
    }
    if (row.line !== null || row.memory !== null) continue;
    open.set(personId, { closeness: row.closeness, trust: row.trust, tension: row.tension });
  }
  return open;
}

/** What someone is to the reader, in the words the other prompts use. */
function toReader(type: string | null): string | null {
  if (!type) return null;
  return relationshipMeaning(type) ?? type;
}

/**
 * Backfills each covered player's current story, up to `limit`; counts only.
 * With `dryRun`, only counts what it would take, and asks the model nothing.
 */
export async function backfillCurrentStandings(
  deps: { generator?: Generator; limit?: number; dryRun?: boolean; rollout?: LifeStateRollout } = {}
): Promise<Record<string, number>> {
  const owed = await standingsBackfillOwed(deps.rollout);
  const queue = owed.slice(0, deps.limit ?? owed.length);
  const result = {
    owed: owed.length,
    queued: queue.length,
    backfilled: 0,
    people: 0,
    failed: 0,
    skipped: 0,
  };
  if (deps.dryRun) return result;

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const done = await backfillStandings(next.userId, next.sessionId, {
            generator: deps.generator,
            rollout: deps.rollout,
          });
          if (done) {
            result.backfilled += 1;
            result.people += done.recorded;
          } else {
            result.skipped += 1;
          }
        } catch {
          // Logged by `backfillStandings`; the story stays owed for a later run.
          result.failed += 1;
        }
      }
    })
  );
  return result;
}
