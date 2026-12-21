import { and, desc, eq, gte, isNotNull, isNull, lte } from 'drizzle-orm';
import { env } from '@/env';
import { db } from '@/index';
import { pushDevices, pushSends, storylineSessions, storyTurns, users } from '@/db/schema/tables';
import { track } from '@/lib/analytics/analytics';
import { withIosClient } from '@/lib/analytics/client-context';
import { ENERGY_LOOKBACK_MS, pointsBackAt } from '../sessions/energy.service';
import { apnsConfigured } from './apns';
import {
  BATTERY_BACK_POINTS,
  decidePush,
  lifePush,
  MESSAGES,
  ruledOutEarly,
  storyWaitingMessage,
  windowProperties,
  type PushFacts,
} from './push.policy';
import { playWindowFor } from './play-window';
import { sendToUser } from './push.service';
import { lifeInProgress } from '../life/deal.service';
import { crossingWaitingFor } from '../duets/crossings.service';
import { LIFE_PUSH_KINDS, type PushKind } from './push.types';

/** The facts `decidePush` needs for one player, or null with no story or when the cheap rules already rule it out. */
async function factsFor(
  userId: string,
  unlimitedEnergy: boolean,
  now: Date
): Promise<{ facts: PushFacts; lastTurnId: string; life: boolean } | null> {
  const [last] = await db
    .select({
      id: storyTurns.id,
      createdAt: storyTurns.createdAt,
      stage: storylineSessions.stage,
      endedAt: storylineSessions.endedAt,
    })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    // Never a season on the shelf, or one replaced or dropped (the season
    // swap): "story waiting" is about the story they're in.
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(desc(storyTurns.createdAt))
    .limit(1);
  if (!last) return null;
  // Their latest beat is a life's (the life game): they are sent only the
  // battery and "your life is waiting" (`lifePush`). A life that has ended
  // has nothing waiting: nothing is sent until the next one has a beat.
  const life = last.stage !== null;
  if (life && last.endedAt !== null) return null;

  const sends = await db
    .select({ kind: pushSends.kind, sentAt: pushSends.sentAt, anchor: pushSends.anchorTurnId })
    .from(pushSends)
    .where(eq(pushSends.userId, userId))
    .orderBy(desc(pushSends.sentAt));
  // A week gone, or one sent in the last 20 hours: nothing more to read.
  if (ruledOutEarly({ lastTurnAt: last.createdAt, lastSentAt: sends[0]?.sentAt ?? null }, now)) {
    return null;
  }

  // The battery just after the latest turn, from the spends up to it, counted
  // as energy counts them: a free beat spent nothing.
  const spent = await db
    .select({ at: storyTurns.createdAt })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        gte(storyTurns.createdAt, new Date(last.createdAt.getTime() - ENERGY_LOOKBACK_MS)),
        lte(storyTurns.createdAt, last.createdAt),
        eq(storyTurns.free, false)
      )
    );
  const spentAt = spent.map((row) => row.at);
  // Ran out: under a whole point after it. Back: half full again.
  const ranOut = pointsBackAt(spentAt, last.createdAt, 1) !== null;
  const backAt = ranOut ? pointsBackAt(spentAt, last.createdAt, BATTERY_BACK_POINTS) : null;

  const [device] = await db
    .select({ lastSeenAt: pushDevices.lastSeenAt, timeZone: pushDevices.timeZone })
    .from(pushDevices)
    .where(eq(pushDevices.userId, userId))
    .orderBy(desc(pushDevices.lastSeenAt))
    .limit(1);
  if (!device) return null;

  const [owed] = await db
    .select({ id: storylineSessions.id })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylineSessions.replyDueAt),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .limit(1);

  // A reply's notification held for their window (reply.sweep.ts) is coming.
  const [held] = await db
    .select({ id: storyTurns.id })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(and(eq(storylineSessions.userId, userId), isNotNull(storyTurns.pushHeldUntil)))
    .limit(1);

  return {
    lastTurnId: last.id,
    life,
    facts: {
      lastTurnAt: last.createdAt,
      ranOut,
      backAt,
      lastSeenAt: device.lastSeenAt,
      timeZone: device.timeZone,
      sends: sends
        .filter((send) => send.anchor === last.id)
        // "Your life is waiting" takes "story waiting"'s place and its count.
        .map((send) => ({
          kind: (send.kind === 'life_waiting' ? 'story_waiting' : send.kind) as PushKind,
          sentAt: send.sentAt,
        })),
      lastSentAt: sends[0]?.sentAt ?? null,
      unlimitedEnergy,
      // A story's reply or crossing never holds back, or sends for, a life.
      replyOwed: !life && (owed !== undefined || held !== undefined),
      window: await playWindowFor(db, userId, device.timeZone, now),
      crossingWaiting: !life && (await crossingWaitingFor(db, userId, device.lastSeenAt)),
    },
  };
}

/**
 * Whether the player's latest beat leaves them at the break between two
 * episodes: answered, ending its episode, and not the story's end (as
 * `episodeBreakView` reads it; a reply owed holds "story waiting" back first).
 */
async function atEpisodeBreak(turnId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: storyTurns.id })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNotNull(storyTurns.selectedChoiceId),
        isNotNull(storyTurns.episode),
        eq(storyTurns.endsEpisode, true),
        eq(storyTurns.isEnding, false)
      )
    );
  return row !== undefined;
}

/** The notifications that are due. Off until `PUSH_ENABLED` says otherwise. */
export async function sweepPush(now = new Date()): Promise<Record<string, number>> {
  const result = { due: 0, delivered: 0, undelivered: 0 };
  if (env.PUSH_ENABLED !== 'true' || !apnsConfigured()) return result;

  const players = await db
    .selectDistinct({ id: users.id, role: users.role })
    .from(users)
    .innerJoin(pushDevices, eq(pushDevices.userId, users.id))
    .where(eq(users.pushEnabled, true));

  for (const { id, role } of players) {
    const found = await factsFor(id, role === 'admin', now);
    const decision = found && decidePush(found.facts, now);
    if (!found || !decision) continue;
    // A life is sent its own two notifications and no story's. The block is
    // the account's, not the session's: an account with a life in progress
    // is never sent a story's notification, even when its latest beat is a
    // story's (a life just dealt, with no beat yet), and only kinds outside
    // `LIFE_PUSH_KINDS` are held back, so the battery (the account's) still
    // comes back, in the life's words. Decided here, before a row is claimed,
    // so nothing is ever recorded as sent that `sendToUser` would refuse.
    const living = found.life || (await lifeInProgress(id));
    // "story waiting" becomes "your life is waiting" only on a life's own beat.
    const forLife =
      found.life || (living && LIFE_PUSH_KINDS.includes(decision.kind))
        ? lifePush(decision.kind)
        : null;
    if (living && !forLife) continue;
    const kind: PushKind = forLife?.kind ?? decision.kind;
    result.due += 1;

    // Written first: if this run is repeated, the unique index stops a second send.
    const [claimed] = await db
      .insert(pushSends)
      .values({
        userId: id,
        kind,
        anchorTurnId: found.lastTurnId,
        ordinal: decision.ordinal,
      })
      .onConflictDoNothing()
      .returning({ id: pushSends.id });
    if (!claimed) continue;

    const { message, copy } = forLife
      ? { message: forLife.message, copy: undefined }
      : decision.kind === 'story_waiting'
        ? storyWaitingMessage({ atEpisodeBreak: await atEpisodeBreak(found.lastTurnId) })
        : { message: MESSAGES[decision.kind], copy: undefined };
    const sent = await sendToUser(id, message, kind);
    if (sent.delivered > 0) {
      result.delivered += 1;
      // Only iPhones get these, so it goes where the iPhone's events go.
      await withIosClient(() =>
        track(id, {
          name: 'push_sent',
          properties: {
            kind,
            ...(copy ? { copy } : {}),
            ...windowProperties(now, found.facts.timeZone, found.facts.window ?? null),
          },
        })
      );
    } else {
      // Nothing arrived, so it doesn't count: the next run tries again.
      await db.delete(pushSends).where(eq(pushSends.id, claimed.id));
      result.undelivered += 1;
    }
  }
  return result;
}
