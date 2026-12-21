import { and, eq, gt, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { db } from '@/index';
import { characters, personStandingChanges, personStandings, storyTurns } from '@/db/schema/tables';

/**
 * Drift, said once (the life game, unit B2c). Time lowers how close someone
 * is when the life jumps years past them (`fadeLifePeople`, logged as a
 * `drift` change against the situation written after the jump). The result
 * of that situation says so, once: "you and dev drifted."
 *
 * Once per spell of not seeing them: the first fade since they were last in
 * a situation is said, and the fades that follow while they stay unseen are
 * not. Seen again (`markSeenInLife`), a later fade is a new one and is said.
 * Never a push, and never on any other result.
 */

type Executor = Pick<typeof db, 'select' | 'selectDistinct'>;

/**
 * Who of a life's people the player has ever met on screen: been on what a
 * situation arrived on, been who a choice turned on, been in an outcome, or
 * joined the life in one. Someone the life was dealt who has never been in a
 * situation fades like anyone, silently: they are never said to have drifted
 * and are never `quiet`, because the player has nobody to miss.
 *
 * From what the life keeps: `joined_at_age` (a joiner is met the day they
 * join), a last-seen date after the day the life started, and each outcome's
 * own `seen` list (read in SQL, so only the ids come back, however long the
 * life is).
 */
export async function metInLife(
  tx: Executor,
  input: { userId: string; storylineId: string; sessionId: string; startedOn: string }
): Promise<Set<string>> {
  const [joined, seenLater, seenOnBeat] = await Promise.all([
    tx
      .select({ personId: characters.personId })
      .from(characters)
      .where(and(eq(characters.storylineId, input.storylineId), isNotNull(characters.joinedAtAge))),
    tx
      .select({ personId: personStandings.personId })
      .from(personStandings)
      .where(
        and(
          eq(personStandings.userId, input.userId),
          gt(personStandings.lifeSeenOn, input.startedOn)
        )
      ),
    tx
      .selectDistinct({
        personId: sql<string>`jsonb_array_elements_text(${storyTurns.outcome}->'seen')`,
      })
      .from(storyTurns)
      .where(
        and(
          eq(storyTurns.sessionId, input.sessionId),
          sql`jsonb_typeof(${storyTurns.outcome}->'seen') = 'array'`
        )
      ),
  ]);
  return new Set([...joined, ...seenLater, ...seenOnBeat].map((row) => row.personId));
}

/**
 * Who the fade that ran with this situation lowered for the first time since
 * they were last seen: person ids. Read before the outcome marks anyone seen.
 * Never someone the player has not met on screen (`metInLife`).
 */
export async function driftSaidOn(
  tx: Executor,
  input: {
    userId: string;
    storylineId: string;
    sessionId: string;
    startedOn: string;
    turnId: string;
  }
): Promise<string[]> {
  const faded = await tx
    .select({ personId: personStandingChanges.personId })
    .from(personStandingChanges)
    .where(
      and(
        eq(personStandingChanges.userId, input.userId),
        eq(personStandingChanges.turnId, input.turnId),
        eq(personStandingChanges.source, 'drift')
      )
    );
  const lowered = [...new Set(faded.map((row) => row.personId))];
  if (lowered.length === 0) return [];
  const met = await metInLife(tx, input);
  const ids = lowered.filter((id) => met.has(id));
  if (ids.length === 0) return [];
  // An earlier fade in the same spell: logged against a situation dated
  // after the day they were last seen.
  const before = await tx
    .select({ personId: personStandingChanges.personId })
    .from(personStandingChanges)
    .innerJoin(storyTurns, eq(storyTurns.id, personStandingChanges.turnId))
    .innerJoin(personStandings, eq(personStandings.personId, personStandingChanges.personId))
    .where(
      and(
        eq(personStandingChanges.userId, input.userId),
        eq(personStandingChanges.storylineId, input.storylineId),
        eq(personStandingChanges.source, 'drift'),
        inArray(personStandingChanges.personId, ids),
        ne(personStandingChanges.turnId, input.turnId),
        gt(storyTurns.lifeDate, personStandings.lifeSeenOn)
      )
    );
  const said = new Set(before.map((row) => row.personId));
  return ids.filter((id) => !said.has(id)).sort();
}
