import type { Reading } from './reading';
import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  characterRelationships,
  characters,
  personRelationships,
  personStandingChanges,
  personStandings,
  persons,
  storyTurns,
} from '@/db/schema/tables';
import type { PublicUser } from '../users/users.types';
import * as sessionReader from '../sessions/sessions.reader';
import * as sessions from '../sessions/sessions.service';
import { CONSEQUENCE_LEASE_MS } from '../sessions/sessions.writer';
import * as timelineReader from '../timeline/timeline.reader';
import { lifeStateCovers, type LifeStateRollout } from './life.service';
import { driftedRows } from './drift.service';
import { failureCode, unmetNames, withoutUnmet } from '@/lib/life/shown';
import {
  movedBy,
  pickRemembered,
  standingOnScreen,
  type Remembered,
  type SettledChange,
  type StandingOnScreen,
} from '@/lib/life/on-screen';

/**
 * Standing on screen (unit 3 of the life build): what the player is shown of
 * how the people in their story see them. Read-only over life state
 * (`life.service.ts`), for the players `STANDING_ON_SCREEN` and `LIFE_STATE`
 * both cover.
 *
 * - `standing` on a person, for people met in the player's current story only:
 *   the closeness bar as cells, the `line` and what they remember
 *   (`castStandings`, `personStanding`).
 * - `remembered` on a beat: the decision before it that someone will remember
 *   (`rememberedFor`).
 *
 * Every read is the player's own rows (`userId`), so in a story for two
 * neither side ever sees the other's. Facts, trust, tension and the 0–100
 * numbers are never read here. A failure is logged (ids and codes only) and
 * read as nothing: showing a standing never costs a response.
 */

export type StandingOnScreenRollout = LifeStateRollout;

/** Whether this player is shown their standings: `STANDING_ON_SCREEN` covers them, and so does `LIFE_STATE`. */
export function standingOnScreenCovers(
  isAdmin: boolean,
  rollout: StandingOnScreenRollout = env.STANDING_ON_SCREEN,
  lifeState: LifeStateRollout = env.LIFE_STATE
): boolean {
  if (rollout === 'off') return false;
  if (!lifeStateCovers(isAdmin, lifeState)) return false;
  return rollout === 'on' || isAdmin;
}

const covers = (user: PublicUser) => standingOnScreenCovers(user.role === 'admin');

type CastMember = { characterId: string; personId: string; name: string; isSelf: boolean };

/** Everyone cast in a storyline of this player's, and who of them is met by `playheadOrder`. */
async function castAsOf(
  userId: string,
  storylineId: string,
  playheadOrder: number
): Promise<{ everyone: CastMember[]; met: CastMember[] }> {
  const [everyone, metIds] = await Promise.all([
    db
      .select({
        characterId: characters.id,
        personId: characters.personId,
        name: persons.name,
        isSelf: persons.isSelf,
      })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(and(eq(characters.storylineId, storylineId), eq(persons.userId, userId))),
    timelineReader.charactersMetUpTo(storylineId, playheadOrder),
  ]);
  // The reader is always met, as in `metCharacterIds`.
  return { everyone, met: everyone.filter((c) => c.isSelf || metIds.has(c.characterId)) };
}

/**
 * What each person is to the player in this story, for the baseline before
 * anything is recorded: read as the consequence step reads it
 * (`life.service.ts`, `relationshipToSelf`), from the story's relationship
 * between the player's character and theirs, typed from `personRelationships`,
 * so the bar starts where the first recorded standing will. No such pair: null
 * (the neutral start), as there.
 */
async function relationshipsInStory(
  userId: string,
  storylineId: string,
  everyone: CastMember[]
): Promise<Map<string, string | null>> {
  const self = everyone.find((c) => c.isSelf);
  if (!self) return new Map();
  const pairs = await db
    .select({ a: characterRelationships.characterAId, b: characterRelationships.characterBId })
    .from(characterRelationships)
    .where(
      and(
        eq(characterRelationships.storylineId, storylineId),
        or(
          eq(characterRelationships.characterAId, self.characterId),
          eq(characterRelationships.characterBId, self.characterId)
        )
      )
    );
  const related = everyone.filter(
    (c) => !c.isSelf && pairs.some((p) => (p.a === self.characterId ? p.b : p.a) === c.characterId)
  );
  if (related.length === 0) return new Map();
  const rows = await db
    .select({
      a: personRelationships.personAId,
      b: personRelationships.personBId,
      relationshipType: personRelationships.relationshipType,
    })
    .from(personRelationships)
    .where(
      and(
        eq(personRelationships.userId, userId),
        or(
          ...related.map((c) => {
            const [a, b] = [self.personId, c.personId].sort();
            return and(eq(personRelationships.personAId, a), eq(personRelationships.personBId, b));
          })
        )
      )
    );
  return new Map(rows.map((r) => [r.a === self.personId ? r.b : r.a, r.relationshipType]));
}

/**
 * The standings of everyone met in the player's current story, by person id;
 * empty when it's another storyline, the player isn't covered or nothing is met.
 */
async function currentStandings(
  user: PublicUser,
  shownSessionId?: string,
  reading: Reading = {}
): Promise<Map<string, StandingOnScreen>> {
  if (!covers(user)) return new Map();
  // For a client that doesn't play lives, the story it is in: never a life
  // played more recently on the same account.
  const current = await sessionReader.currentPlaythrough(
    user.id,
    reading.lives === false ? { lives: 'never' } : {}
  );
  // A storyline's cast is shown as one playthrough has met it: only when that
  // playthrough is the one the reader is in now.
  if (!current || (shownSessionId !== undefined && current.sessionId !== shownSessionId)) {
    return new Map();
  }
  const session = await sessions.getSession(user.id, current.sessionId);
  const { everyone, met } = await castAsOf(user.id, current.storylineId, session.playheadOrder);
  const shown = met.filter((c) => !c.isSelf);
  if (shown.length === 0) return new Map();
  const personIds = shown.map((c) => c.personId);

  const [rows, relationships, latest] = await Promise.all([
    db
      .select({
        personId: personStandings.personId,
        closeness: personStandings.closeness,
        line: personStandings.line,
        memory: personStandings.memory,
        lastSeenAt: personStandings.lastSeenAt,
        chosenCloseness: personStandings.chosenCloseness,
      })
      .from(personStandings)
      .where(
        and(eq(personStandings.userId, user.id), inArray(personStandings.personId, personIds))
      ),
    relationshipsInStory(user.id, current.storylineId, everyone),
    // The latest change per person in this story: which way the bar last
    // moved, or drift written down since and nothing after it.
    db
      .selectDistinctOn([personStandingChanges.personId], {
        personId: personStandingChanges.personId,
        closenessDelta: personStandingChanges.closenessDelta,
        source: personStandingChanges.source,
      })
      .from(personStandingChanges)
      .where(
        and(
          eq(personStandingChanges.userId, user.id),
          eq(personStandingChanges.storylineId, current.storylineId),
          inArray(personStandingChanges.personId, personIds)
        )
      )
      .orderBy(
        personStandingChanges.personId,
        desc(personStandingChanges.createdAt),
        desc(personStandingChanges.id)
      ),
  ]);
  // As of now: drifted since they were last seen (`driftedCloseness`).
  const drifted = await driftedRows(user.id, rows);
  const unmet = unmetNames(everyone, met);
  return new Map(
    shown.map((c) => {
      const row = rows.find((r) => r.personId === c.personId);
      const now = row ? drifted.get(row.personId) : undefined;
      return [
        c.personId,
        standingOnScreen({
          recorded: row ? { ...row, closeness: now?.closeness ?? row.closeness } : null,
          latest: latest.find((r) => r.personId === c.personId) ?? null,
          pendingDrift: now?.drift ?? 0,
          relationshipType: relationships.get(c.personId) ?? null,
          unmet,
        }),
      ];
    })
  );
}

/**
 * `standing` for a storyline's cast (`GET /api/v1/storylines/{id}`), by person
 * id: only when the playthrough the cast is shown from (`sessionId`) is the
 * one the player is in now, only people met in it. No playthrough: none.
 */
export async function castStandings(
  user: PublicUser,
  sessionId: string | null,
  reading: Reading = {}
): Promise<Map<string, StandingOnScreen>> {
  if (sessionId === null) return new Map();
  try {
    return await currentStandings(user, sessionId, reading);
  } catch (error) {
    logOnScreenFailure('cast', error);
    return new Map();
  }
}

/**
 * `standing` for one person (`GET /api/v1/people/{id}`): only someone met in
 * the player's current story; null otherwise.
 */
export async function personStanding(
  user: PublicUser,
  personId: string,
  reading: Reading = {}
): Promise<StandingOnScreen | null> {
  try {
    return (await currentStandings(user, undefined, reading)).get(personId) ?? null;
  } catch (error) {
    logOnScreenFailure('person', error);
    return null;
  }
}

/**
 * `remembered` for a beat of a session: at most one person who will remember
 * an earlier decision in it, or `[]`. Undefined when the player isn't covered
 * (or the read failed): the field is then left off the response.
 *
 * A decision's consequences settle after the beat it led to is sent
 * (`advanceSession`), so a decision is told with the first beat written after
 * it settled: the changes recorded in this session between the previous beat
 * being written and this one. Normally that's the decision two beats back,
 * arriving with the beat after the one it led to. Each change falls in one
 * beat's window, so nothing is said twice; with several in one window (a late
 * settle) only one is told. Met is read as of now, so a re-read can differ
 * once more people are met. Only people met by the session's playhead; a
 * memory naming someone not yet met counts as none (`withoutUnmet`).
 */
export async function rememberedFor(
  user: PublicUser,
  sessionId: string,
  turnId: string
): Promise<Remembered[] | undefined> {
  if (!covers(user)) return undefined;
  try {
    return await readRemembered(user.id, sessionId, turnId);
  } catch (error) {
    logOnScreenFailure('turn', error);
    return undefined;
  }
}

async function readRemembered(
  userId: string,
  sessionId: string,
  turnId: string
): Promise<Remembered[]> {
  // Scoped to the player: someone else's session is a NotFoundError.
  const session = await sessions.getSession(userId, sessionId);
  const turns = await db
    .select({
      id: storyTurns.id,
      turnOrder: storyTurns.turnOrder,
      createdAt: storyTurns.createdAt,
      toldAt: storyTurns.rememberedToldAt,
    })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, session.id), isNull(storyTurns.setAsideAt)))
    .orderBy(asc(storyTurns.turnOrder));
  const index = turns.findIndex((t) => t.id === turnId);
  if (index <= 0) return [];
  const turn = turns[index];
  const previous = turns[index - 1];
  // A choice already told on an earlier beat's stream is never told again.
  const earlier = turns
    .slice(0, index)
    .filter((t) => t.toldAt === null)
    .map((t) => t.id);
  if (earlier.length === 0) return [];

  const rows = await db
    .select({
      id: personStandingChanges.id,
      personId: personStandingChanges.personId,
      turnId: personStandingChanges.turnId,
      closenessDelta: personStandingChanges.closenessDelta,
      memory: personStandingChanges.memory,
      createdAt: personStandingChanges.createdAt,
    })
    .from(personStandingChanges)
    .where(
      and(
        eq(personStandingChanges.userId, userId),
        eq(personStandingChanges.source, 'consequence'),
        inArray(personStandingChanges.turnId, earlier),
        gt(personStandingChanges.createdAt, previous.createdAt),
        lte(personStandingChanges.createdAt, turn.createdAt)
      )
    );
  const changes: SettledChange[] = rows.flatMap((r) =>
    r.turnId ? [{ ...r, turnId: r.turnId, createdAt: new Date(r.createdAt) }] : []
  );
  if (changes.length === 0) return [];
  const picked = await pickForScreen(userId, session, changes);
  return picked ? [picked] : [];
}

/**
 * Of these changes, the one worth telling, as the screen shows it: only people
 * met by the session's playhead, a memory naming someone not yet met counting
 * as none (it neither shows nor makes a change worth telling).
 */
async function pickForScreen(
  userId: string,
  session: { storylineId: string; playheadOrder: number },
  changes: SettledChange[]
): Promise<Remembered | null> {
  const { everyone, met } = await castAsOf(userId, session.storylineId, session.playheadOrder);
  const metPeople = new Map(met.filter((c) => !c.isSelf).map((c) => [c.personId, c]));
  const unmet = unmetNames(everyone, met);
  const readable = changes.map((c) => ({
    ...c,
    memory: withoutUnmet({ line: null, memory: c.memory, facts: [] }, unmet).memory,
  }));
  const picked = pickRemembered(readable, new Set(metPeople.keys()));
  if (!picked) return null;
  const person = metPeople.get(picked.personId)!;
  return {
    person: { id: person.personId, name: person.name, isSelf: false },
    memory: picked.memory,
    turnId: picked.turnId,
    moved: movedBy(picked.closenessDelta),
  };
}

/**
 * How long a streamed beat stays open after `done` for its late note, and how
 * often it looks. Mutable for tests only.
 */
export const lateRememberedTiming = {
  /** At most this long after `done`. */
  waitMs: 15_000,
  pollMs: 250,
  /** Life state lands just after the consequences commit, in its own transaction. */
  lifeGraceMs: 1_500,
};

/**
 * "{name} will remember that" for a streamed beat, sent after `done` (life
 * state, unit 3): the choice this beat led on from, as soon as its
 * consequences settle. Null when there's nothing to tell, the player isn't
 * covered, it took longer than `waitMs`, the client went (`isClosed`) or
 * anything failed (logged): the stream then just closes.
 *
 * Only changes recorded after the beat was written: anything before it was the
 * beat's own window (`rememberedFor`). It waits only for choices whose settle
 * is under way (`consequences_started_at` within the lease): a settle that
 * hasn't started (it starts after the response, without `SETTLE_ALONGSIDE`)
 * isn't waited for. Reads only, holding no lock or lease. The choice is
 * marked told (`rememberedToldAt`, a guarded update) before it's sent, so it
 * is never told again with a later beat; a send that doesn't arrive is lost,
 * never repeated.
 */
export async function lateRemembered(
  user: PublicUser,
  sessionId: string,
  turnId: string,
  isClosed: () => boolean = () => false
): Promise<Remembered[] | null> {
  if (!covers(user)) return null;
  try {
    return await readLateRemembered(user.id, sessionId, turnId, isClosed);
  } catch (error) {
    logOnScreenFailure('late', error);
    return null;
  }
}

async function readLateRemembered(
  userId: string,
  sessionId: string,
  turnId: string,
  isClosed: () => boolean
): Promise<Remembered[] | null> {
  const deadline = Date.now() + lateRememberedTiming.waitMs;
  const session = await sessions.getSession(userId, sessionId);
  const [beat] = await db
    .select({ turnOrder: storyTurns.turnOrder, createdAt: storyTurns.createdAt })
    .from(storyTurns)
    .where(and(eq(storyTurns.id, turnId), eq(storyTurns.sessionId, session.id)));
  if (!beat) return null;

  const earlierTurns = () =>
    db
      .select({
        id: storyTurns.id,
        settledAt: storyTurns.consequencesGeneratedAt,
        abandonedAt: storyTurns.consequencesAbandonedAt,
        startedAt: storyTurns.consequencesStartedAt,
        answered: storyTurns.selectedChoiceId,
        toldAt: storyTurns.rememberedToldAt,
      })
      .from(storyTurns)
      .where(and(eq(storyTurns.sessionId, session.id), lt(storyTurns.turnOrder, beat.turnOrder)));
  const leaseFloor = () => Date.now() - CONSEQUENCE_LEASE_MS;
  const underWay = (t: Awaited<ReturnType<typeof earlierTurns>>[number]) =>
    t.answered !== null &&
    t.settledAt === null &&
    t.abandonedAt === null &&
    t.startedAt !== null &&
    t.startedAt.getTime() > leaseFloor();
  const changesSince = (untold: string[]) =>
    untold.length === 0
      ? Promise.resolve([])
      : db
          .select({
            id: personStandingChanges.id,
            personId: personStandingChanges.personId,
            turnId: personStandingChanges.turnId,
            closenessDelta: personStandingChanges.closenessDelta,
            memory: personStandingChanges.memory,
            createdAt: personStandingChanges.createdAt,
          })
          .from(personStandingChanges)
          .where(
            and(
              eq(personStandingChanges.userId, userId),
              eq(personStandingChanges.source, 'consequence'),
              inArray(personStandingChanges.turnId, untold),
              gt(personStandingChanges.createdAt, beat.createdAt)
            )
          );

  let settledAt: number | null = null;
  for (;;) {
    if (isClosed()) return null;
    const turns = await earlierTurns();
    const untold = turns.filter((t) => t.toldAt === null).map((t) => t.id);
    const waiting = turns.some(underWay);
    const rows = await changesSince(untold);
    if (!waiting) {
      settledAt ??= Date.now();
      const changes: SettledChange[] = rows.flatMap((r) =>
        r.turnId ? [{ ...r, turnId: r.turnId, createdAt: new Date(r.createdAt) }] : []
      );
      const picked = changes.length > 0 ? await pickForScreen(userId, session, changes) : null;
      if (picked) {
        // Marked before it's sent: told at most once, even if this send is lost.
        const [marked] = await db
          .update(storyTurns)
          .set({ rememberedToldAt: new Date() })
          .where(and(eq(storyTurns.id, picked.turnId), isNull(storyTurns.rememberedToldAt)))
          .returning({ id: storyTurns.id });
        return marked ? [picked] : null;
      }
      // Settled with nothing yet: life state may still be landing. Nothing
      // was under way at all (no settle started): nothing to wait for.
      const anySettledSince = turns.some(
        (t) => t.settledAt !== null && t.settledAt.getTime() >= beat.createdAt.getTime()
      );
      if (!anySettledSince || Date.now() - settledAt >= lateRememberedTiming.lifeGraceMs) {
        return null;
      }
    }
    if (Date.now() + lateRememberedTiming.pollMs > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, lateRememberedTiming.pollMs));
  }
}

/** Ids and codes only: the error can carry story text. */
function logOnScreenFailure(stage: 'cast' | 'person' | 'turn' | 'late', error: unknown): void {
  console.warn(
    JSON.stringify({ event: 'standing_on_screen_failed', stage, as: failureCode(error) })
  );
}
