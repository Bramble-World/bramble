import { and, asc, eq, gt, inArray, lte, or } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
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
import * as timelineReader from '../timeline/timeline.reader';
import { getSelfPerson } from '../persons/persons.reader';
import { lifeStateCovers, type LifeStateRollout } from './life.service';
import { failureCode, unmetNames, withoutUnmet } from '@/lib/life/shown';
import {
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

/** What each person is to the player, for the baseline before anything is recorded. */
async function relationshipsToSelf(
  userId: string,
  personIds: string[]
): Promise<Map<string, string | null>> {
  const self = await getSelfPerson(userId);
  const others = personIds.filter((id) => id !== self?.id);
  if (!self || others.length === 0) return new Map();
  const pairs = others.map((id) => {
    const [a, b] = [self.id, id].sort();
    return and(eq(personRelationships.personAId, a), eq(personRelationships.personBId, b));
  });
  const rows = await db
    .select({
      a: personRelationships.personAId,
      b: personRelationships.personBId,
      relationshipType: personRelationships.relationshipType,
    })
    .from(personRelationships)
    .where(and(eq(personRelationships.userId, userId), or(...pairs)));
  return new Map(rows.map((r) => [r.a === self.id ? r.b : r.a, r.relationshipType]));
}

/**
 * The standings of everyone met in the player's current story, by person id;
 * empty when it's another storyline, the player isn't covered or nothing is met.
 */
async function currentStandings(
  user: PublicUser,
  storylineId?: string
): Promise<Map<string, StandingOnScreen>> {
  if (!covers(user)) return new Map();
  const current = await sessionReader.currentPlaythrough(user.id);
  if (!current || (storylineId !== undefined && current.storylineId !== storylineId)) {
    return new Map();
  }
  const session = await sessions.getSession(user.id, current.sessionId);
  const { everyone, met } = await castAsOf(user.id, current.storylineId, session.playheadOrder);
  const shown = met.filter((c) => !c.isSelf);
  if (shown.length === 0) return new Map();
  const personIds = shown.map((c) => c.personId);

  const [rows, relationships] = await Promise.all([
    db
      .select({
        personId: personStandings.personId,
        closeness: personStandings.closeness,
        line: personStandings.line,
        memory: personStandings.memory,
      })
      .from(personStandings)
      .where(
        and(eq(personStandings.userId, user.id), inArray(personStandings.personId, personIds))
      ),
    relationshipsToSelf(user.id, personIds),
  ]);
  const unmet = unmetNames(everyone, met);
  return new Map(
    shown.map((c) => [
      c.personId,
      standingOnScreen({
        recorded: rows.find((r) => r.personId === c.personId) ?? null,
        relationshipType: relationships.get(c.personId) ?? null,
        unmet,
      }),
    ])
  );
}

/**
 * `standing` for a storyline's cast (`GET /api/v1/storylines/{id}`), by person
 * id: only when it's the player's current story, only people met in it.
 */
export async function castStandings(
  user: PublicUser,
  storylineId: string
): Promise<Map<string, StandingOnScreen>> {
  try {
    return await currentStandings(user, storylineId);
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
  personId: string
): Promise<StandingOnScreen | null> {
  try {
    return (await currentStandings(user)).get(personId) ?? null;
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
 * arriving with the beat after the one it led to. Each change falls in exactly
 * one beat's window, so nothing is said twice, and re-reading a beat says the
 * same. Only people met by the session's playhead; a memory naming someone
 * not yet met is left out (`withoutUnmet`), the note kept.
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
    .select({ id: storyTurns.id, turnOrder: storyTurns.turnOrder, createdAt: storyTurns.createdAt })
    .from(storyTurns)
    .where(eq(storyTurns.sessionId, session.id))
    .orderBy(asc(storyTurns.turnOrder));
  const index = turns.findIndex((t) => t.id === turnId);
  if (index <= 0) return [];
  const turn = turns[index];
  const previous = turns[index - 1];
  const earlier = turns.slice(0, index).map((t) => t.id);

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

  const { everyone, met } = await castAsOf(userId, session.storylineId, session.playheadOrder);
  const metPeople = new Map(met.filter((c) => !c.isSelf).map((c) => [c.personId, c]));
  const picked = pickRemembered(changes, new Set(metPeople.keys()));
  if (!picked) return [];
  const person = metPeople.get(picked.personId)!;
  const { memory } = withoutUnmet(
    { line: null, memory: picked.memory, facts: [] },
    unmetNames(everyone, met)
  );
  return [
    {
      person: { id: person.personId, name: person.name, isSelf: false },
      memory,
      turnId: picked.turnId,
    },
  ];
}

/** Ids and codes only: the error can carry story text. */
function logOnScreenFailure(stage: 'cast' | 'person' | 'turn', error: unknown): void {
  console.warn(
    JSON.stringify({ event: 'standing_on_screen_failed', stage, as: failureCode(error) })
  );
}
