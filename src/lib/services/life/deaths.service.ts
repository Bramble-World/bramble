import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/index';
import { characters, persons, storylineSessions } from '@/db/schema/tables';
import { bornYear, diedWhen } from '@/lib/life/deaths';

/**
 * Who has died in this player's lives (the life game, unit B3), for what
 * shows a person: People, a storyline's cast, and the phone's threads.
 *
 * Someone who has died stays where they were, as someone who has died: their
 * row carries when (`died`, the year and month on the life's clock) and the
 * year they were born when their age was ever known, and their thread is read
 * only. Never how.
 */
export type CastDeath = {
  died: { year: number; month: number };
  bornYear: number | null;
};

/** By person id. Empty for a player nobody has died on. */
export async function castDeaths(userId: string): Promise<Map<string, CastDeath>> {
  const rows = await db
    .select({
      personId: characters.personId,
      bornAtAge: characters.bornAtAge,
      diedOn: characters.diedOn,
      startedOn: storylineSessions.lifeStartedOn,
    })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .innerJoin(storylineSessions, eq(storylineSessions.storylineId, characters.storylineId))
    .where(
      and(
        eq(persons.userId, userId),
        eq(storylineSessions.userId, userId),
        isNotNull(characters.diedAtAge),
        isNotNull(characters.diedOn),
        isNotNull(storylineSessions.stage)
      )
    );
  const deaths = new Map<string, CastDeath>();
  for (const row of rows) {
    if (!row.diedOn || !row.startedOn) continue;
    deaths.set(row.personId, {
      died: diedWhen(row.diedOn),
      bornYear: bornYear(row.startedOn, row.bornAtAge),
    });
  }
  return deaths;
}

/** The same, only for an app that plays lives: any other is told nothing of a life. */
export async function castDeathsFor(
  userId: string,
  reading: { lives?: boolean }
): Promise<Map<string, CastDeath>> {
  return reading.lives ? castDeaths(userId) : new Map();
}
