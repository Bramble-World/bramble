import { and, asc, desc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  personRelationships,
  personStandings,
  persons,
  storylineSessions,
  storylines,
  storyTurns,
} from '@/db/schema/tables';
import { castFacts, type CastEvent, type CastFacts } from '@/lib/life/cast-facts';
import { readOutcome } from '@/lib/life/play';
import { failureCode } from '@/lib/life/shown';
import type { Reading } from './reading';

/**
 * What an app that plays lives is told about the people in a life (the life
 * game, unit B2c): each person's kind, the year they joined, their age now,
 * whether they've gone quiet, and a partner's or an ex's years
 * (`cast-facts.ts`). Read-only, and derived: from the cast's own rows, the
 * fade, and the life's stored outcomes.
 *
 * Only for a life, and only for an app that plays lives (`reading.lives`
 * true): for anything else every function here answers nothing, so a story's
 * people and an older build's responses are exactly what they were. Every
 * read is the player's own rows. A failure is logged (ids and codes only)
 * and read as nothing: these facts never cost a response.
 */

export type PersonLifeFacts = CastFacts & {
  /** What they are to the character, in the life's own words: "mom", "girlfriend". */
  relationshipType: string | null;
};

/** The facts of everyone in a life of this player's, by person id; null when it is no life, or not for this app. */
export async function lifeCastFacts(
  userId: string,
  storylineId: string,
  reading: Reading
): Promise<Map<string, PersonLifeFacts> | null> {
  if (reading.lives !== true) return null;
  try {
    return await readCastFacts(userId, storylineId);
  } catch (error) {
    console.warn(JSON.stringify({ event: 'life_cast_facts_failed', as: failureCode(error) }));
    return null;
  }
}

/** One person's, in the latest life they are in; null for someone in no life, or not for this app. */
export async function personLifeFacts(
  userId: string,
  personId: string,
  reading: Reading
): Promise<PersonLifeFacts | null> {
  if (reading.lives !== true) return null;
  try {
    const [cast] = await db
      .select({ storylineId: characters.storylineId })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .innerJoin(storylines, eq(storylines.id, characters.storylineId))
      .where(
        and(
          eq(characters.personId, personId),
          eq(persons.userId, userId),
          eq(persons.isSelf, false),
          eq(storylines.userId, userId),
          isNotNull(storylines.lifeSheet)
        )
      )
      .orderBy(desc(storylines.createdAt))
      .limit(1);
    if (!cast) return null;
    return (await readCastFacts(userId, cast.storylineId))?.get(personId) ?? null;
  } catch (error) {
    console.warn(JSON.stringify({ event: 'life_cast_facts_failed', as: failureCode(error) }));
    return null;
  }
}

/** The facts of everyone in the life this player is living now; null when they are in none, or not for this app. */
export async function currentLifeFacts(
  userId: string,
  reading: Reading
): Promise<Map<string, PersonLifeFacts> | null> {
  if (reading.lives !== true) return null;
  try {
    const [life] = await db
      .select({ storylineId: storylineSessions.storylineId })
      .from(storylineSessions)
      .where(
        and(
          eq(storylineSessions.userId, userId),
          isNotNull(storylineSessions.stage),
          isNull(storylineSessions.endedAt),
          isNull(storylineSessions.droppedAt)
        )
      )
      .orderBy(desc(storylineSessions.createdAt))
      .limit(1);
    return life ? await readCastFacts(userId, life.storylineId) : null;
  } catch (error) {
    console.warn(JSON.stringify({ event: 'life_cast_facts_failed', as: failureCode(error) }));
    return null;
  }
}

async function readCastFacts(
  userId: string,
  storylineId: string
): Promise<Map<string, PersonLifeFacts> | null> {
  // The life's one session: where its clock is. A story has none.
  const [session] = await db
    .select({
      id: storylineSessions.id,
      age: storylineSessions.age,
      startedOn: storylineSessions.lifeStartedOn,
    })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(storylineSessions.storylineId, storylineId),
        isNotNull(storylineSessions.stage)
      )
    )
    .orderBy(desc(storylineSessions.createdAt))
    .limit(1);
  if (!session || session.age === null || !session.startedOn) return null;

  const cast = await db
    .select({
      personId: characters.personId,
      isSelf: persons.isSelf,
      kind: characters.lifeKind,
      bornAtAge: characters.bornAtAge,
      joinedAtAge: characters.joinedAtAge,
    })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(and(eq(characters.storylineId, storylineId), eq(persons.userId, userId)));
  const self = cast.find((member) => member.isSelf);
  const others = cast.filter((member) => !member.isSelf);
  if (others.length === 0) return new Map();
  const ids = others.map((member) => member.personId);

  const [pairs, standings, turns] = await Promise.all([
    self
      ? db
          .select({
            a: personRelationships.personAId,
            b: personRelationships.personBId,
            type: personRelationships.relationshipType,
          })
          .from(personRelationships)
          .where(
            and(
              eq(personRelationships.userId, userId),
              or(
                eq(personRelationships.personAId, self.personId),
                eq(personRelationships.personBId, self.personId)
              )
            )
          )
      : [],
    db
      .select({ personId: personStandings.personId, lifeFaded: personStandings.lifeFaded })
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, ids))),
    // What the life's outcomes said of anyone: who joined, who became a
    // partner or an ex, each in the life's year of the beat it answered.
    db
      .select({ date: storyTurns.lifeDate, outcome: storyTurns.outcome })
      .from(storyTurns)
      .where(
        and(
          eq(storyTurns.sessionId, session.id),
          isNotNull(storyTurns.outcome),
          isNull(storyTurns.setAsideAt)
        )
      )
      .orderBy(asc(storyTurns.turnOrder)),
  ]);

  const events = new Map<string, CastEvent[]>();
  const say = (personId: string, event: CastEvent) =>
    events.set(personId, [...(events.get(personId) ?? []), event]);
  for (const turn of turns) {
    const outcome = readOutcome(turn.outcome);
    if (!outcome || !turn.date) continue;
    const year = Number(turn.date.slice(0, 4));
    for (const joined of outcome.joined) {
      say(joined.personId, { what: 'joined', year, relationship: joined.relationship });
    }
    for (const changed of outcome.changed) say(changed.personId, { what: changed.kind, year });
  }

  const relationshipOf = (personId: string) =>
    pairs.find((pair) => pair.a === personId || pair.b === personId)?.type ?? null;
  return new Map(
    others.map((member) => {
      const relationship = relationshipOf(member.personId);
      return [
        member.personId,
        {
          ...castFacts({
            characterAge: session.age!,
            startedOn: session.startedOn!,
            member: {
              kind: member.kind,
              bornAtAge: member.bornAtAge,
              joinedAtAge: member.joinedAtAge,
              relationship,
              lifeFaded: standings.find((row) => row.personId === member.personId)?.lifeFaded ?? 0,
            },
            events: events.get(member.personId) ?? [],
          }),
          relationshipType: relationship,
        },
      ];
    })
  );
}
