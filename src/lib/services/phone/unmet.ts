import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  eventParticipants,
  events,
  persons,
  storylineSessions,
} from '@/db/schema/tables';
import { unmetNames } from '@/lib/life/shown';

/**
 * Per session, the first names of people in its story the player hasn't met
 * by where they are in it (`unmetNames`), from the timeline alone, so every
 * phone app reads the same: anything naming one is left out, as the beat
 * writer leaves out a standing that names one (`withoutUnmet`). Shared by the
 * DM app and the calendar.
 */
export async function unmetBySession(
  userId: string,
  played: readonly { sessionId: string; storylineId: string }[]
): Promise<Map<string, string[]>> {
  const sessionIds = [...new Set(played.map((b) => b.sessionId))];
  if (sessionIds.length === 0) return new Map();
  const storylineIds = [...new Set(played.map((b) => b.storylineId))];

  const [cast, metRows] = await Promise.all([
    db
      .select({
        storylineId: characters.storylineId,
        characterId: characters.id,
        personId: characters.personId,
        name: persons.name,
        isSelf: persons.isSelf,
      })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(and(inArray(characters.storylineId, storylineIds), eq(persons.userId, userId))),
    db
      .selectDistinct({
        sessionId: storylineSessions.id,
        characterId: eventParticipants.characterId,
      })
      .from(storylineSessions)
      .innerJoin(
        events,
        and(
          eq(events.storylineId, storylineSessions.storylineId),
          lte(events.narrativeOrder, storylineSessions.playheadOrder)
        )
      )
      .innerJoin(eventParticipants, eq(eventParticipants.eventId, events.id))
      .where(and(inArray(storylineSessions.id, sessionIds), eq(storylineSessions.userId, userId)))
      .orderBy(asc(storylineSessions.id)),
  ]);

  const unmet = new Map<string, string[]>();
  for (const sessionId of sessionIds) {
    const storylineId = played.find((b) => b.sessionId === sessionId)!.storylineId;
    const everyone = cast.filter((c) => c.storylineId === storylineId);
    const metIds = new Set(
      metRows.filter((r) => r.sessionId === sessionId).map((r) => r.characterId)
    );
    const met = everyone.filter((c) => c.isSelf || metIds.has(c.characterId));
    unmet.set(sessionId, unmetNames(everyone, met));
  }
  return unmet;
}
