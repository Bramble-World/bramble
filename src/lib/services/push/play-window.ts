import { and, desc, eq, gte, isNotNull, lte } from 'drizzle-orm';
import { db } from '@/index';
import { pushDevices, storylineSessions, storyTurns, users } from '@/db/schema/tables';
import { localHoursOf } from '@/lib/utils/local-time';
import type { Executor } from '../executor';
import { hourCounts, playWindowOf, WINDOW_DAYS, type PlayWindow } from './push.policy';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When this player usually plays (`playWindowOf`): the local hours, in their
 * time zone, of the beats they answered (`responded_at`, so never a beat the
 * server wrote while they were away) in the `WINDOW_DAYS` up to `now`. One
 * query. Null while it isn't known, and whenever it can't be read: a failure
 * here falls back to the hours everyone had before, and never stops a sweep
 * or a story.
 */
export async function playWindowFor(
  tx: Executor,
  userId: string,
  timeZone: string,
  now = new Date()
): Promise<PlayWindow | null> {
  try {
    // In a savepoint: called inside the answer's transaction (`dueFor`), a
    // failed read must not abort it.
    const rows = await tx.transaction((read) =>
      read
        .select({ at: storyTurns.respondedAt })
        .from(storyTurns)
        .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
        .where(
          and(
            eq(storylineSessions.userId, userId),
            isNotNull(storyTurns.respondedAt),
            gte(storyTurns.respondedAt, new Date(now.getTime() - WINDOW_DAYS * DAY_MS)),
            lte(storyTurns.respondedAt, now)
          )
        )
    );
    const instants = rows.flatMap((row) => (row.at ? [row.at] : []));
    return playWindowOf(hourCounts(localHoursOf(instants, timeZone)));
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'play_window_failed',
        error: error instanceof Error ? error.name : 'unknown',
      })
    );
    return null;
  }
}

/**
 * The player's time zone (`timeZoneOf`, pauses.ts: the account's, else their
 * most recently seen push device's, else UTC) and play window: what every
 * notification's timing needs. Never throws: with neither readable, UTC and
 * no window.
 */
export async function pushTimingFor(
  userId: string,
  now = new Date()
): Promise<{ timeZone: string; window: PlayWindow | null }> {
  let timeZone = 'UTC';
  try {
    const [account] = await db
      .select({ timeZone: users.timeZone })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const [device] = account?.timeZone
      ? []
      : await db
          .select({ timeZone: pushDevices.timeZone })
          .from(pushDevices)
          .where(eq(pushDevices.userId, userId))
          .orderBy(desc(pushDevices.lastSeenAt))
          .limit(1);
    timeZone = account?.timeZone ?? device?.timeZone ?? 'UTC';
  } catch {
    return { timeZone, window: null };
  }
  return { timeZone, window: await playWindowFor(db, userId, timeZone, now) };
}
