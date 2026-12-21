import { and, desc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import type { db } from '@/index';
import { storylineSessions, storyTurns } from '@/db/schema/tables';
import { readOutcome } from '@/lib/life/play';

/**
 * The beat a life's twist came out on (the life game, unit B2c). Nothing is
 * stored for it: the reveal is stamped on the session in the transaction
 * that writes that beat (`advanceLifeClock`, `twist_revealed_at`), so the
 * beat is the life's latest one written no later than the stamp. A reveal
 * the server forced is stamped the same way.
 */

type Executor = Pick<typeof db, 'selectDistinctOn'>;

export type TwistReveal = {
  turnId: string;
  /** How old the character was on that beat. */
  revealedAtAge: number;
  /** That beat's own "what happened" line, once its choice has an outcome; null until then, or if none was written. */
  line: string | null;
};

/** The reveal beat of each of these sessions that has one, by session id. */
export async function twistReveals(
  tx: Executor,
  sessionIds: readonly string[]
): Promise<Map<string, TwistReveal>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await tx
    .selectDistinctOn([storyTurns.sessionId], {
      sessionId: storyTurns.sessionId,
      turnId: storyTurns.id,
      age: storyTurns.age,
      outcome: storyTurns.outcome,
    })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(
      and(
        inArray(storyTurns.sessionId, [...sessionIds]),
        isNotNull(storylineSessions.twistRevealedAt),
        isNotNull(storyTurns.age),
        lte(storyTurns.createdAt, storylineSessions.twistRevealedAt)
      )
    )
    .orderBy(storyTurns.sessionId, desc(storyTurns.createdAt), desc(storyTurns.turnOrder));
  return new Map(
    rows.map((row) => [
      row.sessionId,
      { turnId: row.turnId, revealedAtAge: row.age!, line: readOutcome(row.outcome)?.line ?? null },
    ])
  );
}

/** One session's, or null while the twist is still sealed. */
export async function twistRevealOf(tx: Executor, sessionId: string): Promise<TwistReveal | null> {
  return (await twistReveals(tx, [sessionId])).get(sessionId) ?? null;
}
