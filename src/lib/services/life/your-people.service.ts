import { storiesOnly, type Reading } from './reading';
import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  characters,
  eventParticipants,
  events,
  personStandingChanges,
  personStandings,
  persons,
  storylineSessions,
  storylines,
} from '@/db/schema/tables';
import type { PublicUser } from '../users/users.types';
import { lifeStateCovers, type LifeStateRollout } from './life.service';
import { driftedRows, relationshipsToSelf } from './drift.service';
import { failureCode, unmetNames } from '@/lib/life/shown';
import { standingOnScreen } from '@/lib/life/on-screen';
import { peopleInYourLife, type LifePerson, type PeopleInYourLife } from '@/lib/life/your-people';

/**
 * "who's in your life?" (unit 5 of the life build): everyone the player has
 * met across all their stories, as `GET /api/v1/people` returns it, for the
 * players `LIFE_SCREEN` and `LIFE_STATE` both cover. Read-only; nothing is
 * stored, and there's nothing the player can change.
 *
 * - **Met** is met in any of the player's playthroughs: in a beat at or before
 *   that playthrough's playhead, as the storyline's cast is cut. Someone cast
 *   in a story but not reached yet isn't shown, and their first name is a
 *   spoiler: a `line` or memory naming them is dropped (`unmetNames` over
 *   every story of the player's, met over every playthrough).
 * - **Last seen in** is the story of the most recently played playthrough
 *   they've been met in.
 * - **Sections** come from cast tiers (`peopleInYourLife`); extras and anyone
 *   unjudged are left out.
 *
 * Every read is scoped to the player's own rows (`userId`): their persons,
 * storylines, sessions and standings. In a story for two the other player's
 * character is this player's own person, and the other player's standings
 * are never read. Trust, tension, the 0–100 numbers and facts are never read.
 */

export type LifeScreenRollout = LifeStateRollout;

/** Whether this player is shown who's in their life: `LIFE_SCREEN` covers them, and so does `LIFE_STATE`. */
export function lifeScreenCovers(
  isAdmin: boolean,
  rollout: LifeScreenRollout = env.LIFE_SCREEN,
  lifeState: LifeStateRollout = env.LIFE_STATE
): boolean {
  if (rollout === 'off') return false;
  if (!lifeStateCovers(isAdmin, lifeState)) return false;
  return rollout === 'on' || isAdmin;
}

/**
 * The two sections for this player, or null when they aren't shown any: a
 * guest, a player the switches don't cover, or a read that failed (logged as
 * `life_screen_failed`, code only). Showing it never costs a response.
 */
export async function peopleInLife(
  user: PublicUser,
  reading: Reading = {}
): Promise<PeopleInYourLife | null> {
  if (user.isGuest) return null;
  if (!lifeScreenCovers(user.role === 'admin')) return null;
  try {
    return peopleInYourLife(await metPeople(user.id, reading));
  } catch (error) {
    console.warn(JSON.stringify({ event: 'life_screen_failed', as: failureCode(error) }));
    return null;
  }
}

/** Everyone (not the player) this player has met in any playthrough, with their standing. */
async function metPeople(userId: string, reading: Reading): Promise<LifePerson[]> {
  const [seen, everyone] = await Promise.all([
    lastSeen(userId, reading),
    castInAnyStory(userId, reading),
  ]);
  if (seen.length === 0) return [];
  const metIds = seen.map((s) => s.personId);

  const [people, standings, latest, relationships] = await Promise.all([
    db
      .select({ id: persons.id, name: persons.name, tier: persons.castTier })
      .from(persons)
      .where(and(eq(persons.userId, userId), inArray(persons.id, metIds))),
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
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, metIds))),
    // The latest change per person, in any story: which way the bar last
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
          eq(personStandingChanges.userId, userId),
          inArray(personStandingChanges.personId, metIds)
        )
      )
      .orderBy(
        personStandingChanges.personId,
        desc(personStandingChanges.createdAt),
        desc(personStandingChanges.id)
      ),
    relationshipsToSelf(userId, metIds),
  ]);
  // As of now: drifted since they were last seen (`driftedCloseness`).
  const drifted = await driftedRows(userId, standings);

  const unmet = unmetNames(
    everyone,
    people.map((p) => ({ name: p.name }))
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  const recordedNow = (personId: string) => {
    const row = standings.find((r) => r.personId === personId);
    return row ? { ...row, closeness: drifted.get(personId)?.closeness ?? row.closeness } : null;
  };
  return seen.flatMap((s) => {
    const person = byId.get(s.personId);
    if (!person) return [];
    const relationshipType = relationships.get(s.personId) ?? null;
    return [
      {
        personId: person.id,
        name: person.name,
        tier: person.tier,
        relationshipType,
        lastSeenIn: { storylineId: s.storylineId, title: s.title, at: s.at },
        standing: standingOnScreen({
          recorded: recordedNow(s.personId),
          latest: latest.find((r) => r.personId === s.personId) ?? null,
          pendingDrift: drifted.get(s.personId)?.drift ?? 0,
          relationshipType,
          unmet,
        }),
      },
    ];
  });
}

/**
 * Each person met in any of the player's playthroughs (in a beat at or before
 * its playhead), with the story of the most recently played one.
 */
async function lastSeen(
  userId: string,
  reading: Reading
): Promise<{ personId: string; storylineId: string; title: string; at: Date }[]> {
  const rows = await db
    .selectDistinctOn([characters.personId], {
      personId: characters.personId,
      storylineId: storylines.id,
      title: storylines.title,
      at: storylineSessions.lastActiveAt,
    })
    .from(storylineSessions)
    .innerJoin(
      storylines,
      and(eq(storylines.id, storylineSessions.storylineId), eq(storylines.userId, userId))
    )
    .innerJoin(
      events,
      and(
        eq(events.storylineId, storylineSessions.storylineId),
        lte(events.narrativeOrder, storylineSessions.playheadOrder)
      )
    )
    .innerJoin(eventParticipants, eq(eventParticipants.eventId, events.id))
    .innerJoin(
      characters,
      and(
        eq(characters.id, eventParticipants.characterId),
        eq(characters.storylineId, storylineSessions.storylineId)
      )
    )
    .innerJoin(
      persons,
      and(
        eq(persons.id, characters.personId),
        eq(persons.userId, userId),
        eq(persons.isSelf, false)
      )
    )
    .where(and(eq(storylineSessions.userId, userId), storiesOnly(reading)))
    .orderBy(characters.personId, desc(storylineSessions.lastActiveAt), storylines.id);
  return rows.map((r) => ({ ...r, at: new Date(r.at) }));
}

/** Everyone (not the player) cast in any of the player's stories, met or not: whose names can spoil. */
async function castInAnyStory(
  userId: string,
  reading: Reading
): Promise<{ name: string; isSelf: boolean }[]> {
  return db
    .selectDistinct({ name: persons.name, isSelf: persons.isSelf })
    .from(characters)
    .innerJoin(
      storylines,
      and(eq(storylines.id, characters.storylineId), eq(storylines.userId, userId))
    )
    .innerJoin(persons, and(eq(persons.id, characters.personId), eq(persons.userId, userId)))
    .where(
      and(
        eq(persons.isSelf, false),
        reading.lives === false ? isNull(storylines.lifeSheet) : undefined
      )
    );
}
