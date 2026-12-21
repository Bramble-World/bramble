import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  characters,
  duets,
  personStandingChanges,
  personStandings,
  persons,
  storylineSessions,
  users,
} from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { castPrompt, type CastMember } from '@/lib/ai/prompts/cast.prompt';
import { relationshipMeaning } from '@/lib/ai/prompts/relationship';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import {
  capMainCast,
  MAIN_CAST_MAX,
  combineTier,
  type CastSignals,
  type CastTier,
  type MainCastMember,
} from '@/lib/life/cast';
import type { Executor } from '../executor';
import { assembleSessionContext, assembleStorylineContext } from '../generation/context.reader';
import type { StorylineContext } from '../generation/generation.types';
import { contextAsOf } from '../generation/playhead';
import * as sessions from '../sessions/sessions.service';
import { failureKind, onceMoreIfTransient } from '../endings/ending.service';
import { recordsLifeState, type LifeStateRollout } from './life.service';

/**
 * Cast tiers: who a player's life is about, judged one story at a time.
 *
 * Unit 2 of the life build, step 1, and silent: nothing reads a tier into a
 * prompt or a response yet. When a story ends (the ending sweep), or once for
 * each player's current story (`judge-current-casts`), a model sorts its cast
 * into main, supporting and extra; `src/lib/life/cast.ts` decides what that
 * does to the tiers people already hold. A failure is logged and counted, and
 * never touches the story or its ending (invariants.md §5).
 */

/** Attempts at one session's cast, in all. Past it nothing tries again. */
export const CAST_MAX_ATTEMPTS = 3;

/**
 * How long a claimed attempt holds the session before another may start:
 * longer than one attempt can take (two calls of `CAST_DEADLINE_MS`), so the
 * sweep and the backfill never overtake each other on the same story.
 */
export const CAST_LEASE_MS = 3 * 60_000;

/** One model call's deadline. The answer is a few ids and words. */
const CAST_DEADLINE_MS = 60_000;

export type CastTrigger = 'sweep' | 'backfill';

/**
 * Claims an attempt at this session's cast, or null when it isn't this
 * caller's to make: judged already (since it ended, for an ended story),
 * attempted within the lease, or, for a counted attempt, at the cap. One
 * conditional UPDATE by the database's clock, as the ending's claim.
 *
 * A story judged while it was going (the backfill) is owed a judgment again
 * once it ends: that is the one that sees the whole story. The backfill's
 * attempts aren't counted (`counts: false`), so a failed backfill never uses
 * up the attempts the end-of-story judgment has; it is run by hand, so it
 * needs no cap of its own. Its claims still take the lease.
 */
export async function claimCastAttempt(
  sessionId: string,
  { counts = true }: { counts?: boolean } = {}
): Promise<number | null> {
  const leaseStart = sql`now() - make_interval(secs => ${CAST_LEASE_MS / 1000})`;
  const [claimed] = await db
    .update(storylineSessions)
    .set({
      ...(counts ? { castAttempts: sql`${storylineSessions.castAttempts} + 1` } : {}),
      castAttemptedAt: sql`now()`,
    })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        // Never a life (the life game): its cast is never judged as a story's.
        isNull(storylineSessions.stage),
        castOwed(),
        counts ? lt(storylineSessions.castAttempts, CAST_MAX_ATTEMPTS) : undefined,
        or(
          isNull(storylineSessions.castAttemptedAt),
          lt(storylineSessions.castAttemptedAt, leaseStart)
        )
      )
    )
    .returning({ attempts: storylineSessions.castAttempts });
  return claimed?.attempts ?? null;
}

/**
 * A session whose cast is owed a judgment: never judged, or judged before it
 * ended. Judging again is safe: a judgment never lowers a tier.
 */
export function castOwed() {
  return or(
    isNull(storylineSessions.castJudgedAt),
    and(
      isNotNull(storylineSessions.endedAt),
      lt(storylineSessions.castJudgedAt, storylineSessions.endedAt)
    )
  )!;
}

/** What one judgment did, in counts. */
export type CastJudgment = { people: number; main: number; steppedDown: number };

/**
 * Judges one playthrough's cast, up to its playhead, and records the tiers.
 *
 * Null when it isn't this caller's to do: the player isn't covered by
 * `LIFE_STATE`, or the session is judged, at its cap, or being judged. A
 * failure is logged (`cast_judge_failed`, ids and the error's code only) and
 * rethrown; the attempt stays counted, so the next one waits out the lease.
 */
export async function judgeCast(
  userId: string,
  sessionId: string,
  deps: { generator?: Generator; trigger?: CastTrigger; rollout?: LifeStateRollout } = {}
): Promise<CastJudgment | null> {
  if (!(await recordsLifeState(userId, deps.rollout))) return null;
  const session = await sessions.getSession(userId, sessionId);

  const attempt = await claimCastAttempt(sessionId, { counts: deps.trigger !== 'backfill' });
  if (attempt === null) return null;

  try {
    const judgment = await composeJudgment(
      userId,
      sessionId,
      session,
      deps.generator ?? getGenerator()
    );
    console.log(JSON.stringify({ event: 'cast_judged', sessionId, ...judgment }));
    return judgment;
  } catch (error) {
    // The code, never the message: a generation error can carry the playthrough.
    console.warn(
      JSON.stringify({
        event: 'cast_judge_failed',
        sessionId,
        attempt,
        trigger: deps.trigger ?? 'sweep',
        ...failureKind(error),
      })
    );
    throw error;
  }
}

async function composeJudgment(
  userId: string,
  sessionId: string,
  session: { storylineId: string; playheadOrder: number },
  generator: Generator
): Promise<CastJudgment> {
  const [storyline, played] = await Promise.all([
    assembleStorylineContext(userId, session.storylineId),
    assembleSessionContext(userId, sessionId),
  ]);
  const reached = contextAsOf(storyline, session.playheadOrder);
  const others = reached.characters.filter((c) => !c.isSelf);

  if (others.length === 0) {
    await markJudged(db, sessionId);
    return { people: 0, main: 0, steppedDown: 0 };
  }

  const standings = await db
    .select({
      personId: personStandings.personId,
      line: personStandings.line,
      memory: personStandings.memory,
    })
    .from(personStandings)
    .where(
      and(
        eq(personStandings.userId, userId),
        inArray(
          personStandings.personId,
          others.map((c) => c.personId)
        )
      )
    );

  const cast: CastMember[] = others.map((character) => {
    const standing = standings.find((s) => s.personId === character.personId);
    return {
      characterId: character.id,
      name: character.name,
      toYou: toReader(reached, character.id),
      line: standing?.line ?? null,
      memory: standing?.memory ?? null,
    };
  });

  const value = await onceMoreIfTransient(async () => {
    const { value } = await withDeadline(
      (signal) =>
        generator.run(
          castPrompt,
          {
            title: storyline.storyline.title,
            tone: storyline.storyline.tone,
            cast,
            session: played,
          },
          { signal }
        ),
      CAST_DEADLINE_MS
    );
    return value;
  });

  // Each person once, by the first tier the model gave them; unknown handles
  // and the reader (never shown, but never trusted either) are dropped.
  const character = idResolver(others.map((c) => c.id));
  const judged = new Map<string, CastTier>();
  for (const entry of value.cast) {
    const id = character(entry.characterId);
    const person = others.find((c) => c.id === id);
    if (person && !judged.has(person.personId)) judged.set(person.personId, entry.tier);
  }

  return recordTiers(
    userId,
    sessionId,
    others.map((c) => c.personId),
    judged
  );
}

/** What someone is to the reader, in the words the other prompts use. */
function toReader(storyline: StorylineContext, characterId: string): string | null {
  const self = storyline.characters.find((c) => c.isSelf);
  if (!self) return null;
  const pair = storyline.relationships.find(
    (r) =>
      (r.characterAId === self.id && r.characterBId === characterId) ||
      (r.characterBId === self.id && r.characterAId === characterId)
  );
  const type = pair?.relationshipType;
  if (!type) return null;
  return relationshipMeaning(type) ?? type;
}

/**
 * Applies a judgment in one transaction: every person of the player locked in
 * id order (`FOR NO KEY UPDATE`, which doesn't block rows that only reference
 * them, as standings, facts and characters do) (so two judgments for one player queue rather than deadlock, and
 * the cap is counted over a cast nobody else is changing), each judged person
 * in the story raised to the highest of their tier, the judgment (if the model
 * gave one) and their record, then the
 * main cast cut back to `MAIN_CAST_MAX`, and the session marked judged.
 */
export async function recordTiers(
  userId: string,
  sessionId: string,
  storyPersonIds: string[],
  judged: Map<string, CastTier>,
  executor: typeof db = db
): Promise<CastJudgment> {
  return executor.transaction(async (tx) => {
    const everyone = await tx
      .select({ id: persons.id, isSelf: persons.isSelf, castTier: persons.castTier })
      .from(persons)
      .where(eq(persons.userId, userId))
      .orderBy(asc(persons.id))
      .for('no key update');

    const signals = await castSignals(tx, userId);
    const quiet: CastSignals = { hasMemory: false, movement: 0, isDuetPartner: false };

    const tierOf = new Map(everyone.map((p) => [p.id, p.castTier]));
    let people = 0;
    // Everyone in the story, judged or not: someone the model left out still
    // gets the floor their record allows.
    const inStory = new Set(storyPersonIds);
    for (const person of everyone) {
      if (person.isSelf || !inStory.has(person.id)) continue;
      const next = combineTier(
        person.castTier,
        judged.get(person.id) ?? null,
        signals.get(person.id) ?? quiet
      );
      people += 1;
      if (next === null || next === person.castTier) continue;
      await tx
        .update(persons)
        .set({ castTier: next, castTierAt: sql`now()` })
        .where(eq(persons.id, person.id));
      tierOf.set(person.id, next);
    }

    const mains = everyone.filter((p) => !p.isSelf && tierOf.get(p.id) === 'main');
    const steppedDown = await stepDownPastCap(
      tx,
      userId,
      mains.map((p) => p.id),
      signals
    );

    await markJudged(tx, sessionId);
    return { people, main: mains.length - steppedDown.length, steppedDown: steppedDown.length };
  });
}

/**
 * Cuts the player's main cast back to `MAIN_CAST_MAX` (`capMainCast`): the
 * least involved step down to supporting. For a caller that has already
 * locked the player's persons, as `recordTiers` does and the duplicate merge
 * (`merge-people.service.ts`) does. Returns who stepped down.
 */
export async function capPlayerMainCast(tx: Executor, userId: string): Promise<string[]> {
  const mains = await tx
    .select({ id: persons.id })
    .from(persons)
    .where(
      and(eq(persons.userId, userId), eq(persons.isSelf, false), eq(persons.castTier, 'main'))
    );
  if (mains.length <= MAIN_CAST_MAX) return [];
  return stepDownPastCap(
    tx,
    userId,
    mains.map((p) => p.id),
    await castSignals(tx, userId)
  );
}

async function stepDownPastCap(
  tx: Executor,
  userId: string,
  mainIds: string[],
  signals: Map<string, CastSignals>
): Promise<string[]> {
  const lastAppeared = await lastAppearances(tx, mainIds);
  const members: MainCastMember[] = mainIds.map((id) => ({
    personId: id,
    isDuetPartner: signals.get(id)?.isDuetPartner ?? false,
    lastAppearedAt: lastAppeared.get(id) ?? null,
    movement: signals.get(id)?.movement ?? 0,
  }));
  const steppedDown = capMainCast(members);
  if (steppedDown.length > 0) {
    await tx
      .update(persons)
      .set({ castTier: 'supporting', castTierAt: sql`now()` })
      .where(and(eq(persons.userId, userId), inArray(persons.id, steppedDown)));
  }
  return steppedDown;
}

/** Each person's record, as the floor reads it: a memory, their movement, a duet partner. */
async function castSignals(tx: Executor, userId: string): Promise<Map<string, CastSignals>> {
  const [memories, movement, partners] = await Promise.all([
    tx
      .select({ personId: personStandings.personId })
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), sql`${personStandings.memory} IS NOT NULL`)),
    tx
      .select({
        personId: personStandingChanges.personId,
        movement: sql<number>`coalesce(sum(abs(${personStandingChanges.closenessDelta}) + abs(${personStandingChanges.trustDelta}) + abs(${personStandingChanges.tensionDelta})), 0)::int`,
      })
      .from(personStandingChanges)
      // Drift isn't involvement: being away moves nobody into the cast.
      .where(
        and(eq(personStandingChanges.userId, userId), ne(personStandingChanges.source, 'drift'))
      )
      .groupBy(personStandingChanges.personId),
    tx
      .selectDistinct({ personId: characters.personId })
      .from(characters)
      .innerJoin(
        duets,
        or(
          eq(duets.sideAPartnerCharacterId, characters.id),
          eq(duets.sideBPartnerCharacterId, characters.id)
        )
      )
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(eq(persons.userId, userId)),
  ]);

  const signals = new Map<string, CastSignals>();
  const of = (personId: string) => {
    const current = signals.get(personId) ?? {
      hasMemory: false,
      movement: 0,
      isDuetPartner: false,
    };
    signals.set(personId, current);
    return current;
  };
  for (const { personId } of memories) of(personId).hasMemory = true;
  for (const row of movement) of(row.personId).movement = row.movement;
  for (const { personId } of partners) of(personId).isDuetPartner = true;
  return signals;
}

/** When each person was last cast in a story: their newest character. */
async function lastAppearances(tx: Executor, personIds: string[]): Promise<Map<string, Date>> {
  if (personIds.length === 0) return new Map();
  const rows = await tx
    .select({
      personId: characters.personId,
      at: sql<Date>`max(${characters.createdAt})`.mapWith((v: string | Date) => new Date(v)),
    })
    .from(characters)
    .where(inArray(characters.personId, personIds))
    .groupBy(characters.personId);
  return new Map(rows.map((row) => [row.personId, row.at]));
}

async function markJudged(executor: Executor, sessionId: string): Promise<void> {
  await executor
    .update(storylineSessions)
    .set({ castJudgedAt: sql`now()` })
    .where(eq(storylineSessions.id, sessionId));
}

/** The players `LIFE_STATE` covers, as a condition on `users`; null when it covers nobody. */
export function coveredUsers(rollout: LifeStateRollout = env.LIFE_STATE) {
  if (rollout === 'off') return null;
  const live = isNull(users.deletedAt);
  return rollout === 'on' ? live : and(live, eq(users.role, 'admin'));
}

/**
 * The person a guest named in their first story is main cast once the story is
 * claimed (2026-12-07, the user's call): the first story is episode 1 of the
 * player's life, and the ex or crush they named is who it's about. Every
 * non-self person cast in those storylines (the first story casts only the one
 * they named) is raised to main, then the main cast is cut back to
 * `MAIN_CAST_MAX` as a judgment would. Only for players `LIFE_STATE` covers,
 * as every tier write is; the persons are locked in id order, as
 * `recordTiers` locks them. Returns who was raised.
 */
export async function promoteFirstStoryCast(
  userId: string,
  storylineIds: string[],
  rollout?: LifeStateRollout
): Promise<string[]> {
  if (storylineIds.length === 0) return [];
  if (!(await recordsLifeState(userId, rollout))) return [];
  return db.transaction(async (tx) => {
    await tx
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.userId, userId))
      .orderBy(asc(persons.id))
      .for('no key update');
    const named = await tx
      .selectDistinct({ id: persons.id, castTier: persons.castTier })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(
        and(
          inArray(characters.storylineId, storylineIds),
          eq(persons.userId, userId),
          eq(persons.isSelf, false)
        )
      );
    const raised = named.filter((p) => p.castTier !== 'main').map((p) => p.id);
    if (raised.length > 0) {
      await tx
        .update(persons)
        .set({ castTier: 'main', castTierAt: sql`now()` })
        .where(and(eq(persons.userId, userId), inArray(persons.id, raised)));
    }
    await capPlayerMainCast(tx, userId);
    return raised;
  });
}
