import { and, eq, isNull, ne, or } from 'drizzle-orm';
import {
  characters,
  persons,
  personRelationships,
  personStandings,
  playerLife,
  storylines,
  storylineSessions,
  turnChoices,
} from '@/db/schema/tables';
import { track } from '@/lib/analytics/analytics';
import { newSeed } from '@/lib/life/deal/rng';
import { readLifeSheet } from '@/lib/life/deal/sheet';
import { intoFromChoice } from '@/lib/life/guard';
import { addForkFact, readFacts } from '@/lib/life/play';
import { readRoll, readStakes, rollOutcome, rollTyped, type StoredRoll } from '@/lib/life/roll';
import { baselineFor } from '@/lib/life/standing';
import type { Executor } from '../executor';

/**
 * Rolls how a choice in a life comes out, when it is picked (the life game).
 *
 * Called in the transaction that answers the turn, under the session's lock,
 * on the answer that made the turn answered and never on a repeat of it. The
 * roll is written to the choice in one guarded statement (`roll IS NULL`), so
 * a choice has at most one roll for good: a retry, a re-read and the
 * consequence step all read the same one.
 *
 * The seed comes from a real random source (`newSeed`) unless a test passes
 * one; everything else is the stored facts of the life at this moment: the
 * four bars, and how close the character is to whoever the choice involves.
 *
 * A typed reply has no marks of its own and its words are never read for
 * any: it is rolled as the riskiest choice the beat offered (`rollTyped`).
 *
 * The same answer is where who the character is into is decided
 * (`decideInto`): by a picked choice the writer marked as a romantic move, the
 * first time one is picked, and by nothing else.
 *
 * Returns the roll for the caller to count after it commits (`trackRoll`),
 * or null for a turn that isn't a life's, or one already rolled.
 */
export async function rollForAnswer(
  tx: Executor,
  userId: string,
  turn: { id: string; sessionId: string; age?: number | null; lifeKind?: string | null },
  choiceId: string,
  seed: number = newSeed()
): Promise<StoredRoll | null> {
  // A life's beat carries the age it happens at; a story's never does.
  if (turn.age === null || turn.age === undefined) return null;

  const [choice] = await tx
    .select({
      stakes: turnChoices.stakes,
      roll: turnChoices.roll,
      typed: turnChoices.typed,
      fact: turnChoices.fact,
    })
    .from(turnChoices)
    .where(and(eq(turnChoices.id, choiceId), eq(turnChoices.turnId, turn.id)));
  if (!choice) return null;
  const already = readRoll(choice.roll);
  if (already) return already;

  const stakes = readStakes(choice.stakes);
  const [life] = await tx
    .select({
      sheet: storylines.lifeSheet,
      happiness: playerLife.happiness,
      health: playerLife.health,
      money: playerLife.money,
      reputation: playerLife.reputation,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(playerLife, eq(playerLife.userId, storylineSessions.userId))
    .where(and(eq(storylineSessions.id, turn.sessionId), eq(storylineSessions.userId, userId)));
  const sheet = life ? readLifeSheet(life.sheet) : null;
  if (!life || !sheet) return null;

  const bars = {
    happiness: life.happiness ?? sheet.bars.happiness,
    health: life.health ?? sheet.bars.health,
    money: life.money ?? sheet.bars.money,
    reputation: life.reputation ?? sheet.bars.reputation,
  };
  let roll: StoredRoll;
  if (choice.typed) {
    // Their own words: rolled as the riskiest thing the beat offered.
    const offered = await tx
      .select({ stakes: turnChoices.stakes })
      .from(turnChoices)
      .where(and(eq(turnChoices.turnId, turn.id), ne(turnChoices.id, choiceId)));
    const marked = [];
    for (const row of offered) {
      if (row.stakes === null) continue;
      const read = readStakes(row.stakes);
      marked.push({
        stakes: read,
        closeness: read.involves ? await closenessTo(tx, userId, read.involves) : null,
      });
    }
    roll = rollTyped(marked, bars, seed);
  } else {
    roll = rollOutcome(
      stakes,
      { bars, closeness: stakes.involves ? await closenessTo(tx, userId, stakes.involves) : null },
      seed
    );
  }

  const written = await tx
    .update(turnChoices)
    .set({ roll })
    .where(and(eq(turnChoices.id, choiceId), isNull(turnChoices.roll)))
    .returning({ id: turnChoices.id });
  if (written.length === 0) return null;

  // Only a choice offered and marked: never a typed reply, whatever it says.
  if (!choice.typed && stakes.romance) {
    await decideInto(tx, turn.sessionId, stakes.romance, stakes.involves);
  }
  // A big fork's pick is a fact of the life from the moment it is picked,
  // whatever the roll makes of it. Here, with the roll, so it is recorded
  // once, and before the outcome is written (which is told it as a fact).
  if (!choice.typed && turn.lifeKind === 'fork' && choice.fact) {
    await keepForkFact(tx, turn.sessionId, choice.fact, turn.age);
  }

  return roll;
}

/** Adds a fork's pick to the life's facts, under the session's lock the answer holds. */
async function keepForkFact(
  tx: Executor,
  sessionId: string,
  fact: string,
  age: number
): Promise<void> {
  const [row] = await tx
    .select({ facts: storylineSessions.lifeFacts })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  await tx
    .update(storylineSessions)
    .set({ lifeFacts: addForkFact(readFacts(row?.facts), fact, age) })
    .where(eq(storylineSessions.id, sessionId));
}

/**
 * Counts a roll (`life_outcome_rolled`): the tier and how it was rolled, never
 * the choice, the situation or a name. Called by the answer once its
 * transaction has committed, never inside it: a roll that was rolled back was
 * never made, and must not be counted.
 */
export async function trackRoll(userId: string, roll: StoredRoll | null): Promise<void> {
  if (!roll) return;
  await track(userId, {
    name: 'life_outcome_rolled',
    properties: { tier: roll.tier, risk: roll.risk, long_shot: roll.longShot },
  });
}

/**
 * How close the character is to someone in the life, 0–100: their recorded
 * standing, or where what they are to the character starts them
 * (`baselineFor`). Null when the id is no one's.
 */
async function closenessTo(
  tx: Executor,
  userId: string,
  characterId: string
): Promise<number | null> {
  const [row] = await tx
    .select({ personId: characters.personId, closeness: personStandings.closeness })
    .from(characters)
    .leftJoin(
      personStandings,
      and(eq(personStandings.personId, characters.personId), eq(personStandings.userId, userId))
    )
    .where(eq(characters.id, characterId));
  if (!row) return null;
  if (row.closeness !== null) return row.closeness;
  const [pair] = await tx
    .select({ relationshipType: personRelationships.relationshipType })
    .from(personRelationships)
    .where(
      and(
        eq(personRelationships.userId, userId),
        or(
          eq(personRelationships.personAId, row.personId),
          eq(personRelationships.personBId, row.personId)
        )
      )
    )
    .limit(1);
  return baselineFor(pair?.relationshipType).closeness;
}

/**
 * Decides who the character is into, from a picked choice marked as a
 * romantic move: once, by the first such choice, in one guarded statement
 * (`life_into IS NULL`). A later choice never changes it. When the choice is
 * with someone in the life who is a she or a he, they decide it over the
 * writer's mark (`intoFromChoice`).
 */
async function decideInto(
  tx: Executor,
  sessionId: string,
  romance: string,
  involves: string | null
): Promise<void> {
  let toward: string | null = null;
  if (involves) {
    const [person] = await tx
      .select({ pronouns: persons.pronouns })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(eq(characters.id, involves));
    toward = person?.pronouns ?? null;
  }
  const into = intoFromChoice(romance, toward);
  if (!into) return;
  await tx
    .update(storylineSessions)
    .set({ lifeInto: into })
    .where(and(eq(storylineSessions.id, sessionId), isNull(storylineSessions.lifeInto)));
}
