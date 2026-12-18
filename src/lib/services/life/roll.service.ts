import { and, eq, isNull, or } from 'drizzle-orm';
import {
  characters,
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
import { readRoll, readStakes, rollOutcome, type StoredRoll } from '@/lib/life/roll';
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
 * Returns null for a turn that isn't a life's.
 */
export async function rollForAnswer(
  tx: Executor,
  userId: string,
  turn: { id: string; sessionId: string; age?: number | null },
  choiceId: string,
  seed: number = newSeed()
): Promise<StoredRoll | null> {
  // A life's beat carries the age it happens at; a story's never does.
  if (turn.age === null || turn.age === undefined) return null;

  const [choice] = await tx
    .select({ stakes: turnChoices.stakes, roll: turnChoices.roll })
    .from(turnChoices)
    .where(and(eq(turnChoices.id, choiceId), eq(turnChoices.turnId, turn.id)));
  if (!choice) return null;
  const already = readRoll(choice.roll);
  if (already) return already;

  // A typed reply has no marks: an ordinary choice (`DEFAULT_STAKES`).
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

  const roll = rollOutcome(
    stakes,
    {
      bars: {
        happiness: life.happiness ?? sheet.bars.happiness,
        health: life.health ?? sheet.bars.health,
        money: life.money ?? sheet.bars.money,
        reputation: life.reputation ?? sheet.bars.reputation,
      },
      closeness: stakes.involves ? await closenessTo(tx, userId, stakes.involves) : null,
    },
    seed
  );

  const written = await tx
    .update(turnChoices)
    .set({ roll })
    .where(and(eq(turnChoices.id, choiceId), isNull(turnChoices.roll)))
    .returning({ id: turnChoices.id });
  if (written.length === 0) return null;

  // The tier and how it was rolled: never the choice, the situation or a name.
  await track(userId, {
    name: 'life_outcome_rolled',
    properties: { tier: roll.tier, risk: roll.risk, long_shot: roll.longShot },
  });
  return roll;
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
