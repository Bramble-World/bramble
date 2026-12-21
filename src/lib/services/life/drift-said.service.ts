import { and, eq, gt, inArray, ne } from 'drizzle-orm';
import type { db } from '@/index';
import { personStandingChanges, personStandings, storyTurns } from '@/db/schema/tables';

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

type Executor = Pick<typeof db, 'select'>;

/**
 * Who the fade that ran with this situation lowered for the first time since
 * they were last seen: person ids. Read before the outcome marks anyone seen.
 */
export async function driftSaidOn(
  tx: Executor,
  input: { userId: string; storylineId: string; turnId: string }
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
  const ids = [...new Set(faded.map((row) => row.personId))];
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
