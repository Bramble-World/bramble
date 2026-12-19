import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { db } from '@/index';
import { characters, personRelationships, persons, storylines } from '@/db/schema/tables';
import { driftedCloseness, type DriftedCloseness, type DriftPerson } from '@/lib/life/standing';
import type { Executor } from '../executor';

/**
 * Drift's reads (stage 2, unit 1): what `driftedStanding` needs of each person
 * besides their standing row, their cast tier and what they are to the player.
 * Every reader of a standing goes through `driftedRows` (or `driftedStanding`
 * with `driftPeople`, where it writes), so the bar, the prompts and the
 * storyteller agree.
 */

/** What each of these people is to the player (`personRelationships` with their own person). */
export async function relationshipsToSelf(
  userId: string,
  personIds: string[],
  executor: Executor = db
): Promise<Map<string, string | null>> {
  if (personIds.length === 0) return new Map();
  const [self] = await executor
    .select({ id: persons.id })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));
  if (!self) return new Map();
  const rows = await executor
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
          and(
            eq(personRelationships.personAId, self.id),
            inArray(personRelationships.personBId, personIds)
          ),
          and(
            eq(personRelationships.personBId, self.id),
            inArray(personRelationships.personAId, personIds)
          )
        )
      )
    );
  return new Map(rows.map((r) => [r.a === self.id ? r.b : r.a, r.relationshipType]));
}

/** Each person's tier and relationship to the player, as drift reads them. */
export async function driftPeople(
  userId: string,
  personIds: string[],
  executor: Executor = db
): Promise<Map<string, DriftPerson>> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return new Map();
  // One after another: inside a transaction these share a client.
  const tiers = await executor
    .select({ id: persons.id, tier: persons.castTier })
    .from(persons)
    .where(and(eq(persons.userId, userId), inArray(persons.id, ids)));
  const relationships = await relationshipsToSelf(userId, ids, executor);
  // People of a life (the life game) never drift by real days: a life's time
  // is its own, and closeness there moves only by choices. Whatever tier one
  // of them is ever given, they are read here as having none.
  const inLife = new Set(
    (
      await executor
        .selectDistinct({ id: characters.personId })
        .from(characters)
        .innerJoin(storylines, eq(storylines.id, characters.storylineId))
        .where(and(inArray(characters.personId, ids), isNotNull(storylines.lifeSheet)))
    ).map((row) => row.id)
  );
  return new Map(
    tiers.map((p) => [
      p.id,
      {
        tier: inLife.has(p.id) ? null : p.tier,
        relationshipType: relationships.get(p.id) ?? null,
      },
    ])
  );
}

/** A standing row as drift reads it: closeness only, as trust and tension never drift. */
export type DriftRow = {
  personId: string;
  closeness: number;
  chosenCloseness: number | null;
  lastSeenAt: Date | null;
};

/**
 * These rows' closeness as of `now`, by person id: each through
 * `driftedCloseness`. Someone who isn't the player's doesn't drift.
 */
export async function driftedRows(
  userId: string,
  rows: readonly DriftRow[],
  now: Date = new Date(),
  executor: Executor = db
): Promise<Map<string, DriftedCloseness>> {
  const people = await driftPeople(
    userId,
    rows.map((r) => r.personId),
    executor
  );
  return new Map(
    rows.map((row) => [
      row.personId,
      driftedCloseness(row, people.get(row.personId) ?? NOT_DRIFTING, now),
    ])
  );
}

const NOT_DRIFTING: DriftPerson = { tier: null, relationshipType: null };
