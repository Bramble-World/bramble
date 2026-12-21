import { and, asc, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import { storylineSessions, users } from '@/db/schema/tables';
import type { Generator } from '@/lib/ai';
import type { LifeStateRollout } from './life.service';
import {
  CAST_LEASE_MS,
  CAST_MAX_ATTEMPTS,
  castOwed,
  coveredUsers,
  judgeCast,
} from './cast.service';

/**
 * How far back the sweep looks for ended stories to judge. Only recent ones:
 * turning life state on for everyone shouldn't judge every story ever played.
 * Each player's current story is judged once by `judge-current-casts` instead.
 */
export const CAST_SWEEP_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** Casts judged per run, at most. Each is one model call, or two. */
export const CAST_SWEEP_BATCH = 20;

/** Casts judged at once within a run. */
const LANES = 4;

/**
 * The ended sessions whose cast is still owed a judgment (never judged, or
 * judged by the backfill while still going): their ending written, ended
 * within the window, under the attempt cap and not attempted
 * within the lease, for players `LIFE_STATE` covers. Oldest first.
 */
export async function castsOwed(
  limit = CAST_SWEEP_BATCH,
  rollout: LifeStateRollout = env.LIFE_STATE
) {
  const covered = coveredUsers(rollout);
  if (!covered) return [];
  const windowStart = sql`now() - make_interval(secs => ${CAST_SWEEP_WINDOW_MS / 1000})`;
  const leaseStart = sql`now() - make_interval(secs => ${CAST_LEASE_MS / 1000})`;
  return db
    .select({ sessionId: storylineSessions.id, userId: storylineSessions.userId })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(
      and(
        covered,
        isNotNull(storylineSessions.endedAt),
        isNotNull(storylineSessions.ending),
        // Never a life (the life game): its cast is its own (`cast-kind.ts`).
        isNull(storylineSessions.stage),
        castOwed(),
        gt(storylineSessions.endedAt, windowStart),
        lt(storylineSessions.castAttempts, CAST_MAX_ATTEMPTS),
        or(
          isNull(storylineSessions.castAttemptedAt),
          lt(storylineSessions.castAttemptedAt, leaseStart)
        )
      )
    )
    .orderBy(asc(storylineSessions.endedAt))
    .limit(limit);
}

/**
 * Judges the casts of stories that have ended. Every five minutes, as its own
 * job (`cast-sweep`), so a story's cast is judged once its ending page is
 * written, and a slow run never holds up the endings.
 */
export async function sweepCastTiers(
  deps: { generator?: Generator; limit?: number; rollout?: LifeStateRollout } = {}
): Promise<Record<string, number>> {
  const owed = await castsOwed(deps.limit, deps.rollout);
  const result = { castsOwed: owed.length, castsJudged: 0, castsFailed: 0, castsSkipped: 0 };

  const queue = [...owed];
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const judged = await judgeCast(next.userId, next.sessionId, {
            generator: deps.generator,
            trigger: 'sweep',
            rollout: deps.rollout,
          });
          if (judged) result.castsJudged += 1;
          else result.castsSkipped += 1;
        } catch {
          // Logged by `judgeCast`, and tried again on a later run until the cap.
          result.castsFailed += 1;
        }
      }
    })
  );
  return result;
}
