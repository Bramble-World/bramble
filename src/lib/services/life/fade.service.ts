import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  personRelationships,
  persons,
  personStandingChanges,
  personStandings,
} from '@/db/schema/tables';
import { fadeStep } from '@/lib/life/fade';
import { baselineFor } from '@/lib/life/standing';

/**
 * Closeness fading by life-years (the life game, unit B2b): `src/lib/life/fade.ts`
 * decides, this reads and writes.
 *
 * Run once a beat is written, with the date the life has reached: everyone in
 * the life who hasn't been in a situation for more than the set number of
 * life-years loses a little closeness for each further year, down to their
 * floor. Nothing here reads the real date, and real-time drift never touches
 * a life's people (`drift.service.ts`).
 *
 * Where someone was last seen is `person_standings.life_seen_on`, set when an
 * outcome is settled (`markSeenInLife`) and when someone joins; someone with
 * no row yet was last seen the day the life started (only the cast it was
 * dealt can have none). What has already been taken since is `life_faded`, so running this
 * twice for the same date takes nothing the second time, and a run that
 * failed is caught up by the next.
 */
export async function fadeLifePeople(input: {
  userId: string;
  storylineId: string;
  /** The day the life started: where the dealt cast was last seen until a situation says otherwise. */
  startedOn: string;
  /** The date the life has reached. */
  date: string;
  /** The beat just written, which the change log names. */
  turnId: string;
}): Promise<number> {
  const cast = await db
    .select({ personId: characters.personId, kind: characters.lifeKind })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(
      and(
        eq(characters.storylineId, input.storylineId),
        eq(persons.isSelf, false),
        // Someone who has died stops fading: they stay as close as they were.
        isNull(characters.diedAtAge)
      )
    );
  if (cast.length === 0) return 0;
  const ids = cast.map((member) => member.personId).sort();

  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(personStandings)
      .where(and(eq(personStandings.userId, input.userId), inArray(personStandings.personId, ids)))
      .orderBy(asc(personStandings.personId))
      .for('update');
    const byPerson = new Map(rows.map((row) => [row.personId, row]));
    const pairs = await tx
      .select({
        a: personRelationships.personAId,
        b: personRelationships.personBId,
        type: personRelationships.relationshipType,
      })
      .from(personRelationships)
      .where(eq(personRelationships.userId, input.userId));
    const relationshipOf = (personId: string) =>
      pairs.find((pair) => pair.a === personId || pair.b === personId)?.type ?? null;

    let faded = 0;
    for (const personId of ids) {
      const row = byPerson.get(personId);
      const relationship = relationshipOf(personId);
      const kind = cast.find((member) => member.personId === personId)?.kind ?? null;
      const standing = row ?? baselineFor(relationship);
      // A row from before fading was kept (no date on it) starts from today:
      // nothing is taken for years nobody was counting.
      if (row && !row.lifeSeenOn) {
        await tx
          .update(personStandings)
          .set({ lifeSeenOn: input.date, lifeFaded: 0 })
          .where(eq(personStandings.id, row.id));
        continue;
      }
      const seenOn = row?.lifeSeenOn ?? input.startedOn;
      const { step, faded: taken } = fadeStep({
        closeness: standing.closeness,
        seenOn,
        date: input.date,
        faded: row?.lifeFaded ?? 0,
        relationship,
        kind,
      });
      if (taken === (row?.lifeFaded ?? 0) && step === 0) continue;
      const closeness = standing.closeness - step;
      if (row) {
        await tx
          .update(personStandings)
          .set({
            closeness,
            // Where the fade left them is where the next choice starts from.
            chosenCloseness: closeness,
            lifeSeenOn: seenOn,
            lifeFaded: taken,
          })
          .where(eq(personStandings.id, row.id));
      } else {
        await tx
          .insert(personStandings)
          .values({
            userId: input.userId,
            personId,
            closeness,
            trust: standing.trust,
            tension: standing.tension,
            lifeSeenOn: seenOn,
            lifeFaded: taken,
          })
          .onConflictDoNothing({ target: personStandings.personId });
      }
      if (step === 0) continue;
      faded += 1;
      // Logged as drift is: time did it, not a choice.
      await tx.insert(personStandingChanges).values({
        userId: input.userId,
        personId,
        storylineId: input.storylineId,
        turnId: input.turnId,
        source: 'drift',
        closenessDelta: -step,
        trustDelta: 0,
        tensionDelta: 0,
        closenessAfter: closeness,
        trustAfter: standing.trust,
        tensionAfter: standing.tension,
        line: null,
        memory: null,
      });
    }
    return faded;
  });
}

/**
 * Marks everyone in a settled situation as seen on the life's date: whoever
 * was on the beat, whoever the choice turned on, and whoever the outcome
 * moved. Their fading starts again from here. Someone with no standing yet
 * gets a row at their baseline, which is what every read already takes them
 * to be. In the outcome's transaction.
 */
export async function markSeenInLife(
  tx: Pick<typeof db, 'insert'>,
  input: {
    userId: string;
    date: string;
    people: ReadonlyArray<{ personId: string; relationship: string | null }>;
  }
): Promise<void> {
  const seen = [...new Map(input.people.map((p) => [p.personId, p])).values()].sort((a, b) =>
    a.personId < b.personId ? -1 : 1
  );
  for (const person of seen) {
    await tx
      .insert(personStandings)
      .values({
        userId: input.userId,
        personId: person.personId,
        ...baselineFor(person.relationship),
        lifeSeenOn: input.date,
        lifeFaded: 0,
      })
      .onConflictDoUpdate({
        target: personStandings.personId,
        set: { lifeSeenOn: input.date, lifeFaded: 0 },
      });
  }
}
