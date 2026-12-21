import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import { storylineSessions, users } from '@/db/schema/tables';
import type { Generator } from '@/lib/ai';
import type { LifeStateRollout } from './life.service';
import { coveredUsers, judgeCast } from './cast.service';

/**
 * Every covered player's current story, once: the session they played last,
 * ended or not, when its cast is owed a judgment (`castOwed`'s rule). A player
 * whose latest story is judged already is skipped; an older story is never
 * judged in its place. Its attempts aren't counted against the cap
 * (`claimCastAttempt`), so a story judged here mid-way is judged again, in
 * full, by the cast sweep once it ends.
 */
export async function currentCastsOwed(rollout: LifeStateRollout = env.LIFE_STATE) {
  const covered = coveredUsers(rollout);
  if (!covered) return [];
  const latest = await db
    .selectDistinctOn([storylineSessions.userId], {
      sessionId: storylineSessions.id,
      userId: storylineSessions.userId,
      castJudgedAt: storylineSessions.castJudgedAt,
      endedAt: storylineSessions.endedAt,
    })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    // Never a life (the life game): the player's latest story.
    .where(and(covered, isNull(storylineSessions.stage)))
    .orderBy(storylineSessions.userId, desc(storylineSessions.lastActiveAt));
  return latest
    .filter((s) => s.castJudgedAt === null || (s.endedAt !== null && s.castJudgedAt < s.endedAt))
    .map(({ sessionId, userId }) => ({ sessionId, userId }));
}

/** Concurrent judgments in the backfill: gentle on the provider and the database. */
const LANES = 3;

/** Judges each covered player's current story, up to `limit`; counts only. */
export async function judgeCurrentCasts(
  deps: { generator?: Generator; limit?: number; dryRun?: boolean; rollout?: LifeStateRollout } = {}
): Promise<Record<string, number>> {
  const owed = await currentCastsOwed(deps.rollout);
  const queue = owed.slice(0, deps.limit ?? owed.length);
  const result = { owed: owed.length, queued: queue.length, judged: 0, failed: 0, skipped: 0 };
  if (deps.dryRun) return result;

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const judged = await judgeCast(next.userId, next.sessionId, {
            generator: deps.generator,
            trigger: 'backfill',
            rollout: deps.rollout,
          });
          if (judged) result.judged += 1;
          else result.skipped += 1;
        } catch {
          // Logged by `judgeCast`; a later run tries again until the cap.
          result.failed += 1;
        }
      }
    })
  );
  return result;
}
