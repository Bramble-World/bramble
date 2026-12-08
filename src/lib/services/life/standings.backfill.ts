import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  events,
  personFacts,
  personStandingChanges,
  personStandings,
  persons,
  storylines,
  storylineSessions,
  storyTemplates,
  storyTurns,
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
import type { SessionContext } from '../generation/generation.types';
import { assembleSessionContext, assembleStorylineContext } from '../generation/context.reader';
import { contextAsOf } from '../generation/playhead';
import * as sessions from '../sessions/sessions.service';
import { failureKind, onceMoreIfTransient } from '../endings/ending.service';
import { coveredUsers } from './cast.service';
import {
  recordsLifeState,
  relationshipToSelf,
  trimFacts,
  type LifeStateRollout,
} from './life.service';

/**
 * The standings backfill: players start building life state from their
 * ChatGPT stories, the ones about their real people (unit 1 of the life build,
 * PR 2). No other story is ever read.
 *
 * The consequence step records how people see the player one decision at a
 * time, from when `LIFE_STATE` covers them. The choices made before that left
 * nothing, so this reads each of a covered player's ChatGPT stories once,
 * oldest first, up to the first choice not settled before their cutoff
 * (`backfillCutoffs`: when `LIFE_STATE` was switched on for them), in one model
 * call each (`standings.backfill`), and starts the people in it from what has
 * already happened. The same real person can be in several, so a later story
 * builds on what an earlier one recorded. Run by hand (`backfill-standings`),
 * never on a request: it never blocks or changes a story.
 *
 * - Only people the live step has never touched: no standing, one still at its
 *   baseline, or one only the backfill has written. Checked again under the
 *   row's lock.
 * - Clamped like the consequence step (`applyDelta`, `cleanText`, `newFacts`),
 *   with a step limit per story (`backfillStepLimit`), and filtered like the
 *   beat writer's view (`withoutUnmet`).
 * - Recorded with `source: 'backfill'` and no beat.
 * - Once per session: `storyline_sessions.standings_backfilled_at` is set at
 *   the end of the same transaction as the writes, guarded, so a failure leaves
 *   nothing half-written and the story owed, and a second run asks the model
 *   nothing.
 */

/** How long a claimed attempt holds the story: longer than two calls of the deadline. */
export const STANDINGS_BACKFILL_LEASE_MS = 5 * 60_000;

/** One model call's deadline. The answer is a few people in words. */
const BACKFILL_DEADLINE_MS = 90_000;

/** Concurrent stories in a run: gentle on the provider and the database. */
const LANES = 3;

/**
 * Where a player's backfill stops: choices settled before then were judged
 * without life state, so they're the backfill's to read; anything settled from
 * then on was judged live. It's `before` (when `LIFE_STATE` was switched on for
 * them, given by whoever runs it), or earlier if a decision of theirs was
 * already recorded live: when the decision behind their first `consequence`
 * change was settled (admins, who were covered first).
 */
export async function backfillCutoffs(userIds: string[], before: Date): Promise<Map<string, Date>> {
  const cutoffs = new Map(userIds.map((id) => [id, before]));
  if (userIds.length === 0) return cutoffs;
  // When the decision behind each live change was settled, not when the
  // change was written: the change lands just after, in its own transaction.
  const live = await db
    .select({
      userId: personStandingChanges.userId,
      since:
        sql<Date | null>`min(coalesce(${storyTurns.consequencesGeneratedAt}, ${personStandingChanges.createdAt}))`.mapWith(
          (v: string | Date | null) => (v === null ? null : new Date(v))
        ),
    })
    .from(personStandingChanges)
    .leftJoin(storyTurns, eq(storyTurns.id, personStandingChanges.turnId))
    .where(
      and(
        eq(personStandingChanges.source, 'consequence'),
        inArray(personStandingChanges.userId, userIds)
      )
    )
    .groupBy(personStandingChanges.userId);
  for (const { userId, since } of live) {
    if (since && since < before) cutoffs.set(userId, since);
  }
  return cutoffs;
}

/** An owed story: a session of a ChatGPT story, with the player it's theirs. */
export type OwedBackfill = { sessionId: string; userId: string };

/**
 * The stories owed a backfill: every session of a story made from the
 * player's ChatGPT stories (its template's `origin` is `chatgpt`), never read
 * before, with at least one choice settled before the player's cutoff
 * (`backfillCutoffs`), for covered players, oldest first per player. Their
 * people are the player's real people, matched across stories, so the same
 * person can be in several and each story builds on the last.
 *
 * Nothing else is ever read: pool stories, the first story, stories for two
 * and imports. Left out too: guests (their story moves with them when they
 * sign up, and from then on it's recorded live) and deleted accounts.
 * `userId` narrows it to one player.
 */
export async function standingsBackfillOwed(
  before: Date,
  rollout: LifeStateRollout = env.LIFE_STATE,
  userId?: string
): Promise<OwedBackfill[]> {
  const covered = coveredUsers(rollout);
  if (!covered) return [];
  const candidates = await db
    .select({
      sessionId: storylineSessions.id,
      userId: storylineSessions.userId,
    })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .innerJoin(
      storyTemplates,
      and(
        eq(storyTemplates.id, storylines.templateId),
        eq(storyTemplates.origin, 'chatgpt'),
        eq(storyTemplates.userId, storylineSessions.userId)
      )
    )
    .where(
      and(
        covered,
        eq(users.isGuest, false),
        eq(storylines.userId, storylineSessions.userId),
        isNull(storylineSessions.standingsBackfilledAt),
        userId ? eq(storylineSessions.userId, userId) : undefined
      )
    )
    .orderBy(storylineSessions.userId, asc(storylineSessions.createdAt), asc(storylineSessions.id));
  if (candidates.length === 0) return [];

  // When each story's first choice was settled: one before the cutoff, or
  // there's nothing in it the live step didn't (or won't) record.
  const firsts = await db
    .selectDistinctOn([storyTurns.sessionId], {
      sessionId: storyTurns.sessionId,
      generatedAt: storyTurns.consequencesGeneratedAt,
      abandonedAt: storyTurns.consequencesAbandonedAt,
    })
    .from(storyTurns)
    .where(
      and(
        inArray(
          storyTurns.sessionId,
          candidates.map((c) => c.sessionId)
        ),
        isNotNull(storyTurns.selectedChoiceId)
      )
    )
    .orderBy(storyTurns.sessionId, asc(storyTurns.turnOrder));
  const firstSettled = new Map(firsts.map((t) => [t.sessionId, t.generatedAt ?? t.abandonedAt]));
  const cutoffs = await backfillCutoffs([...new Set(candidates.map((c) => c.userId))], before);

  return candidates.filter((c) => {
    const settled = firstSettled.get(c.sessionId);
    return settled != null && settled < (cutoffs.get(c.userId) ?? before);
  });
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
 * Backfills one of a player's ChatGPT stories: where the people in it stand,
 * from what has already happened. Null when it isn't this caller's to do: the
 * player isn't covered, is a guest or deleted, the story isn't owed (not a
 * ChatGPT story, read already, nothing settled before the cutoff) or isn't the
 * player's oldest owed one, or it's being read.
 * A failure is logged (`standings_backfill_failed`, the session id and the
 * error's code only) and rethrown, with nothing written; the story stays owed.
 */
export async function backfillStandings(
  userId: string,
  sessionId: string,
  deps: { before: Date; generator?: Generator; rollout?: LifeStateRollout }
): Promise<StandingsBackfill | null> {
  if (!(await recordsLifeState(userId, deps.rollout))) return null;
  const [player] = await db
    .select({ isGuest: users.isGuest, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!player || player.isGuest || player.deletedAt !== null) return null;

  // Only a ChatGPT story that's owed, and only the player's oldest owed one:
  // a later story builds on what the earlier ones recorded.
  const [next] = await standingsBackfillOwed(deps.before, deps.rollout, userId);
  if (next?.sessionId !== sessionId) return null;

  let claimed = false;
  try {
    const session = await sessions.getSession(userId, sessionId);
    if (!(await claimStandingsBackfill(sessionId))) return null;
    claimed = true;
    const cutoff = (await backfillCutoffs([userId], deps.before)).get(userId) ?? deps.before;
    const result = await composeBackfill(
      userId,
      sessionId,
      session,
      cutoff,
      deps.generator ?? getGenerator()
    );
    if (result) {
      console.log(JSON.stringify({ event: 'standings_backfilled', sessionId, ...result }));
    }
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
    // Nothing was written, so the next run may try at once.
    if (claimed) await releaseClaim(sessionId).catch(() => {});
    throw error;
  }
}

async function releaseClaim(sessionId: string): Promise<void> {
  await db
    .update(storylineSessions)
    .set({ standingsBackfillAttemptedAt: null })
    .where(
      and(eq(storylineSessions.id, sessionId), isNull(storylineSessions.standingsBackfilledAt))
    );
}

/**
 * The playthrough as the backfill may read it: every beat up to the first
 * choice that wasn't settled before `cutoff`. That choice, and everything
 * after it, is the live step's (settled with life state, or about to be), so
 * reading it here would count it twice. With how far into the story's
 * timeline the reader had got by then, so nobody met later counts as met.
 */
async function playthroughBefore(
  userId: string,
  sessionId: string,
  playheadOrder: number,
  cutoff: Date
): Promise<{ played: SessionContext; reachedOrder: number }> {
  const [played, settled] = await Promise.all([
    assembleSessionContext(userId, sessionId),
    db
      .select({
        id: storyTurns.id,
        turnOrder: storyTurns.turnOrder,
        answered: storyTurns.selectedChoiceId,
        generatedAt: storyTurns.consequencesGeneratedAt,
        abandonedAt: storyTurns.consequencesAbandonedAt,
      })
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, sessionId)),
  ]);
  const byOrder = new Map(settled.map((t) => [t.turnOrder, t]));
  const stop = played.turns.findIndex((turn) => {
    const row = byOrder.get(turn.turnOrder);
    if (!row?.answered) return false;
    const at = row.generatedAt ?? row.abandonedAt;
    return at === null || at >= cutoff;
  });
  if (stop === -1) return { played, reachedOrder: playheadOrder };

  // Cut short: the reader had reached only as far as the choices read had
  // taken them (the beats their consequences wrote), or where the story began.
  const kept = played.turns.slice(0, stop);
  const readIds = kept.flatMap((turn) => byOrder.get(turn.turnOrder)?.id ?? []);
  const [session] = await db
    .select({
      storylineId: storylineSessions.storylineId,
      from: storylineSessions.startedFromEventId,
    })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  const [reached] = await db
    .select({
      order: sql<number | null>`max(${events.narrativeOrder})`,
      first: sql<number | null>`min(${events.narrativeOrder})`,
    })
    .from(events)
    .where(eq(events.storylineId, session.storylineId));
  const [caused] = readIds.length
    ? await db
        .select({ order: sql<number | null>`max(${events.narrativeOrder})` })
        .from(events)
        .where(inArray(events.triggeredByTurnId, readIds))
    : [{ order: null }];
  const [start] = session.from
    ? await db
        .select({ order: events.narrativeOrder })
        .from(events)
        .where(eq(events.id, session.from))
    : [];
  const floor = start?.order ?? reached?.first ?? playheadOrder;
  const reachedOrder = Math.min(playheadOrder, Math.max(floor, caused?.order ?? floor));
  return { played: { ...played, turns: kept }, reachedOrder };
}

/** A person to record, with the ids the write needs. */
type Candidate = BackfillPerson & { personId: string };

async function composeBackfill(
  userId: string,
  sessionId: string,
  session: { storylineId: string; playheadOrder: number },
  cutoff: Date,
  generator: Generator
): Promise<StandingsBackfill | null> {
  const [storyline, { played, reachedOrder }] = await Promise.all([
    assembleStorylineContext(userId, session.storylineId),
    playthroughBefore(userId, sessionId, session.playheadOrder, cutoff),
  ]);
  // Who the reader had met by the last choice read, not by where they are now.
  const reached = contextAsOf(storyline, reachedOrder);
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
  const open = await backfillOnly(
    db,
    userId,
    cast.map((c) => c.personId)
  );

  const people: Candidate[] = [];
  const seen = new Set<string>();
  for (const character of cast) {
    if (!open.has(character.personId) || seen.has(character.personId)) continue;
    seen.add(character.personId);
    const earlier = open.get(character.personId);
    people.push({
      characterId: character.id,
      personId: character.personId,
      name: character.name,
      toYou: toReader(relationshipToSelf(storyline, character.id)),
      standing: earlier?.standing ?? baselineFor(relationshipToSelf(storyline, character.id)),
      line: earlier?.line ?? null,
      memory: earlier?.memory ?? null,
      facts: earlier?.facts ?? [],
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
            people: people.map(({ characterId, name, toYou, standing, line, memory, facts }) => ({
              characterId,
              name,
              toYou,
              standing,
              line,
              memory,
              facts,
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
        line: changedText(entry.line, person.line),
        memory: changedText(entry.memory, person.memory),
        facts: newFacts(entry.facts, person.facts),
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

  try {
    return await db.transaction(async (tx) => {
      const recorded = await writeAll(tx, userId, storylineId, ordered, limit);
      // The real guard, last, so the session row (which the player's own
      // requests lock) is held only for the commit: a run whose lease ran out
      // while another finished writes nothing.
      const [mine] = await tx
        .update(storylineSessions)
        .set({ standingsBackfilledAt: sql`now()` })
        .where(
          and(eq(storylineSessions.id, sessionId), isNull(storylineSessions.standingsBackfilledAt))
        )
        .returning({ id: storylineSessions.id });
      if (!mine) throw new AlreadyBackfilled();
      return recorded;
    });
  } catch (error) {
    if (error instanceof AlreadyBackfilled) return null;
    throw error;
  }
}

/** Rolls a backfill's writes back when it turns out not to be this run's. */
class AlreadyBackfilled extends Error {}

async function writeAll(
  tx: Executor,
  userId: string,
  storylineId: string,
  ordered: Update[],
  limit: number
): Promise<number> {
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
      .where(and(eq(personStandings.personId, person.personId), eq(personStandings.userId, userId)))
      .for('update');
    if (!current) continue;
    // Checked again under the lock: a decision recorded live since, or
    // anything but the backfill, and they're left alone.
    if (inserted.length === 0 && !(await backfillOnly(tx, userId, [person.personId])).size) {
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
        // Where a choice left them, as far as drift is concerned.
        chosenCloseness: after.closeness,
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
      await trimFacts(tx, person.personId);
    }
    recorded += 1;
  }
  return recorded;
}

/** Where someone stands, as only the backfill has recorded it, for a later story to build on. */
type Earlier = { standing: Standing; line: string | null; memory: string | null; facts: string[] };

/**
 * Of these people, the ones the backfill may record, with what's recorded so
 * far: nobody has recorded them (no standing: `undefined`), they're still at
 * their baseline (no change, fact, line or memory), or only the backfill has
 * (an earlier ChatGPT story's). Anyone the live consequence step has changed,
 * or with words from nowhere the backfill knows, is left out.
 */
async function backfillOnly(
  executor: Executor,
  userId: string,
  personIds: string[]
): Promise<Map<string, Earlier | undefined>> {
  if (personIds.length === 0) return new Map();
  // One after another: inside the backfill's transaction these share a client.
  const rows = await executor
    .select()
    .from(personStandings)
    .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, personIds)));
  const changes = await executor
    .select({ personId: personStandingChanges.personId, source: personStandingChanges.source })
    .from(personStandingChanges)
    .where(
      and(
        eq(personStandingChanges.userId, userId),
        inArray(personStandingChanges.personId, personIds)
      )
    );
  const facts = await executor
    .select({
      personId: personFacts.personId,
      source: personFacts.source,
      content: personFacts.content,
    })
    .from(personFacts)
    .where(and(eq(personFacts.userId, userId), inArray(personFacts.personId, personIds)))
    .orderBy(desc(personFacts.createdAt), desc(personFacts.id));

  const open = new Map<string, Earlier | undefined>();
  for (const personId of personIds) {
    const theirs = changes.filter((c) => c.personId === personId);
    const known = facts.filter((f) => f.personId === personId);
    if (theirs.some((c) => c.source !== 'backfill') || known.some((f) => f.source !== 'backfill')) {
      continue;
    }
    const row = rows.find((r) => r.personId === personId);
    if (!row) {
      if (theirs.length === 0 && known.length === 0) open.set(personId, undefined);
      continue;
    }
    // Words with no backfill change behind them came from somewhere else.
    if (theirs.length === 0 && (row.line !== null || row.memory !== null || known.length > 0)) {
      continue;
    }
    open.set(personId, {
      standing: { closeness: row.closeness, trust: row.trust, tension: row.tension },
      line: row.line,
      memory: row.memory,
      facts: known.map((f) => f.content),
    });
  }
  return open;
}

/** New words, or null when they repeat what is already there. */
function changedText(proposed: string | null, current: string | null): string | null {
  const text = cleanText(proposed);
  return text !== null && text !== current ? text : null;
}

/** What someone is to the reader, in the words the other prompts use. */
function toReader(type: string | null): string | null {
  if (!type) return null;
  return relationshipMeaning(type) ?? type;
}

/**
 * Backfills the owed ChatGPT stories, up to `limit`; counts only. Each
 * player's stories run one after another, oldest first, so a later one builds
 * on the earlier; a failure stops that player's run there, and the next run
 * picks up from it. Players run `LANES` at a time. With `dryRun`, only counts
 * what it would take, and asks the model nothing.
 */
export async function backfillCurrentStandings(deps: {
  before: Date;
  generator?: Generator;
  limit?: number;
  dryRun?: boolean;
  rollout?: LifeStateRollout;
}): Promise<Record<string, number>> {
  const owed = await standingsBackfillOwed(deps.before, deps.rollout);
  const queued = owed.slice(0, deps.limit ?? owed.length);
  const result = {
    owed: owed.length,
    players: new Set(owed.map((s) => s.userId)).size,
    queued: queued.length,
    backfilled: 0,
    people: 0,
    failed: 0,
    skipped: 0,
  };
  if (deps.dryRun) return result;

  const byPlayer = new Map<string, OwedBackfill[]>();
  for (const story of queued) {
    byPlayer.set(story.userId, [...(byPlayer.get(story.userId) ?? []), story]);
  }
  const players = [...byPlayer.values()];

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let stories = players.shift(); stories; stories = players.shift()) {
        for (const [i, next] of stories.entries()) {
          try {
            const done = await backfillStandings(next.userId, next.sessionId, {
              before: deps.before,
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
            // Logged by `backfillStandings`. The player's later stories wait
            // for it: they build on it, so they're left for a later run.
            result.failed += 1;
            result.skipped += stories.length - i - 1;
            break;
          }
        }
      }
    })
  );
  return result;
}
