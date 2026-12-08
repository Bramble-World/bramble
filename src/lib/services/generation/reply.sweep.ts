import { and, asc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import { pushSends, storylineSessions, storyTurns, users } from '@/db/schema/tables';
import type { Generator } from '@/lib/ai';
import { TURN_DEADLINE_MS, withDeadline } from '@/lib/ai/deadline';
import { failureFields } from '@/lib/ai/failure';
import { track } from '@/lib/analytics/analytics';
import { withIosClient } from '@/lib/analytics/client-context';
import { apnsConfigured } from '../push/apns';
import { newTextsMessage } from '../push/push.policy';
import { ownStoryWaitsAtBreak } from '../pool/next.service';
import { dropMorningText } from '../sessions/sessions.writer';
import type { UserRole } from '../users/users.types';
import { assembleStorylineContext } from './context.reader';
import { contextAsOf } from './playhead';
import {
  carriesMorningText,
  firstSurfaceOf,
  morningSenderFor,
  morningTextMessage,
  MORNING_KIND,
} from './morning-text';
import { sendToUser } from '../push/push.service';
import * as sessionReader from '../sessions/sessions.reader';
import { energyFor } from '../sessions/energy.service';
import type { TurnWithChoices } from '../sessions/sessions.types';
import type { PushMessage } from '../push/push.types';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import { SetAsideLostError } from '@/lib/utils/errors';
import { localHour, sweepAction, timeZoneOf, type ReplyLater } from './pauses';
import { advanceSession } from './turns.service';

/** At most this many replies a run. Usually a handful. */
const LIMIT = 30;
/** Replies are never written into, or announced in, these local hours. */
const QUIET_FROM = 22;
const QUIET_UNTIL = 9;

/**
 * Writes the replies that have come due, and says so by notification (the
 * story texts you; pauses.ts). Every five minutes.
 *
 * A reply is the next beat, written the ordinary way (`advanceSession`): it
 * spends a point of battery, and settles what the last choice changed first.
 * One that finds the reader out of battery waits for the next run with some,
 * and one that would arrive in the reader's quiet hours waits for the morning.
 * A reader who asked for it once it was due already has it: the open turn
 * cleared the due time, and nothing is sent. An open turn with the stamp still
 * set is a beat written during the wait (`PAUSE_STORY_GOES_ON`): set aside for
 * the reply if the reader is away from it, otherwise the reply follows their
 * answer to it (`sweepAction`).
 *
 * A morning text (morning-text.ts) is written here too, its own way
 * (`deliverMorningText`): free, but waiting while there's no battery, never
 * setting a beat aside, announced as "you've got a reply" or "a new text"
 * when that's what was written.
 */
export async function sweepReplies(
  deps: { generator?: Generator; now?: Date; limit?: number } = {}
): Promise<Record<string, number>> {
  const now = deps.now ?? new Date();
  const due = await db
    .select({
      sessionId: storylineSessions.id,
      userId: storylineSessions.userId,
      dueAt: storylineSessions.replyDueAt,
      kind: storylineSessions.replyDueKind,
      lastActiveAt: storylineSessions.lastActiveAt,
      lastSeenAt: storylineSessions.lastSeenAt,
      role: users.role,
      pushEnabled: users.pushEnabled,
    })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(
      and(
        isNotNull(storylineSessions.replyDueAt),
        lte(storylineSessions.replyDueAt, now),
        isNull(storylineSessions.endedAt),
        // A season on the shelf keeps its reply for when it's taken up again;
        // one dropped never gets it (the season swap).
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(asc(storylineSessions.replyDueAt))
    .limit(deps.limit ?? LIMIT);

  const result = {
    due: due.length,
    written: 0,
    notified: 0,
    quiet: 0,
    noBattery: 0,
    failed: 0,
    waiting: 0,
    setAside: 0,
    setAsideLost: 0,
    morningWritten: 0,
    morningNotified: 0,
    morningDropped: 0,
    morningQuiet: 0,
    morningNoBattery: 0,
    morningFailed: 0,
  };

  for (const reply of due) {
    // A morning text (morning-text.ts) has its own ways: free, never
    // waiting for battery, never setting a beat aside.
    if (reply.kind === MORNING_KIND) {
      const outcome = await deliverMorningText(reply, now, deps.generator);
      result[outcome] += 1;
      continue;
    }
    const open = await sessionReader.getOpenTurn(db, reply.sessionId);
    const [written] = open
      ? await db
          .select({ at: storyTurns.createdAt })
          .from(storyTurns)
          .where(eq(storyTurns.id, open.id))
      : [];
    const action = sweepAction({
      openTurnAt: written?.at ?? null,
      lastActiveAt: reply.lastActiveAt,
      lastSeenAt: reply.lastSeenAt,
      now,
      goesOn: env.PAUSE_STORY_GOES_ON,
    });
    if (action === 'wait') {
      // A beat written during the wait is open and the reader is with it (or
      // the switch is off): the reply is the beat after their next answer,
      // written by their request, with no push. Never cleared here: a stamp
      // left with a beat open is a reply still owed.
      result.waiting += 1;
      continue;
    }

    const timeZone = await timeZoneOf(db, reply.userId);
    const hour = localHour(now, timeZone);
    if (hour >= QUIET_FROM || hour < QUIET_UNTIL) {
      result.quiet += 1;
      continue;
    }
    if ((await energyFor(reply.userId, reply.role)).remaining <= 0) {
      result.noBattery += 1;
      continue;
    }

    let turn: TurnWithChoices;
    try {
      turn = await withDeadline(
        (signal) =>
          advanceSession(reply.userId, reply.sessionId, {
            generator: deps.generator,
            signal,
            dueReply: true,
            // The reader is away from the open beat: the reply takes its place.
            ...(action === 'set_aside' && open ? { setAside: open.id } : {}),
          }),
        TURN_DEADLINE_MS
      );
    } catch (error) {
      // The reader answered the beat it was to set aside meanwhile: rolled
      // back, and their own request writes the reply after their answer.
      if (error instanceof SetAsideLostError) {
        result.setAsideLost += 1;
        continue;
      }
      // Ids and codes only. The due time stays, so the next run tries again.
      console.warn(
        JSON.stringify({
          event: 'reply_failed',
          sessionId: reply.sessionId,
          ...failureFields(error),
        })
      );
      result.failed += 1;
      continue;
    }
    result.written += 1;
    if (action === 'set_aside') result.setAside += 1;

    const kind = (reply.kind ?? 'soon') as ReplyLater;
    await withIosClient(() =>
      track(reply.userId, {
        name: 'reply_arrived',
        properties: {
          delay: kind,
          late_ms: now.getTime() - (reply.dueAt?.getTime() ?? now.getTime()),
        },
      })
    );

    if (await announce(reply.userId, reply.pushEnabled, turn)) result.notified += 1;
  }
  return result;
}

type DueRow = {
  sessionId: string;
  userId: string;
  dueAt: Date | null;
  pushEnabled: boolean;
  role: UserRole;
};

/**
 * Writes a morning text that has come due (morning-text.ts), and announces
 * it. Free: it spends no battery, but it waits (like a reply) while the
 * player has none, since the app shows a charging desk then, with nothing
 * lit to open. A beat already open (the reader came back and played) or
 * their own story waiting at the break drops it instead. Its notification
 * says "a reply" or "a new text" only when the beat written really opens
 * with its sender's message; otherwise the usual reply wording. A failure
 * is logged and left due, as a reply's is; it never stops the run.
 */
async function deliverMorningText(
  reply: DueRow,
  now: Date,
  generator: Generator | undefined
): Promise<
  | 'morningWritten'
  | 'morningNotified'
  | 'morningDropped'
  | 'morningQuiet'
  | 'morningNoBattery'
  | 'morningFailed'
> {
  try {
    if (
      (await sessionReader.getOpenTurn(db, reply.sessionId)) ||
      (await ownStoryWaitsAtBreak(reply.userId, reply.sessionId))
    ) {
      await dropMorningText(db, reply.sessionId);
      return 'morningDropped';
    }
    const timeZone = await timeZoneOf(db, reply.userId);
    const hour = localHour(now, timeZone);
    if (hour >= QUIET_FROM || hour < QUIET_UNTIL) return 'morningQuiet';
    if ((await energyFor(reply.userId, reply.role)).remaining <= 0) return 'morningNoBattery';

    // Who it's meant to be from, as `generateTurn` works it out.
    const sender = await intendedSender(reply.userId, reply.sessionId);
    const turn = await withDeadline(
      (signal) =>
        advanceSession(reply.userId, reply.sessionId, { generator, signal, dueReply: true }),
      TURN_DEADLINE_MS
    );
    await withIosClient(() =>
      track(reply.userId, {
        name: 'reply_arrived',
        properties: {
          delay: 'tomorrow',
          late_ms: now.getTime() - (reply.dueAt?.getTime() ?? now.getTime()),
          source: 'morning',
        },
      })
    );
    const landed =
      sender !== null &&
      carriesMorningText(await firstSurfaceOf(db, turn.id), sender.conversation.characterId);
    const notified = await announce(
      reply.userId,
      reply.pushEnabled,
      turn,
      landed ? morningTextMessage(sender.source) : replyArrivedMessage(turn)
    );
    return notified ? 'morningNotified' : 'morningWritten';
  } catch (error) {
    // Ids and codes only. The due time stays, so the next run tries again.
    console.warn(
      JSON.stringify({
        event: 'morning_text_reply_failed',
        sessionId: reply.sessionId,
        ...failureFields(error),
      })
    );
    return 'morningFailed';
  }
}

/** The morning text's sender (`morningSenderFor`), or null if it can't be read. */
async function intendedSender(userId: string, sessionId: string) {
  try {
    const session = await sessionReader.getSession(userId, sessionId);
    if (!session) return null;
    const visible = contextAsOf(
      await assembleStorylineContext(userId, session.storylineId),
      session.playheadOrder
    );
    return await morningSenderFor(db, sessionId, visible, session.storylineId);
  } catch {
    return null;
  }
}

/** How many texts a beat arrives with: a count only, never who or what. */
export function textsIn(turn: Pick<TurnWithChoices, 'surfaces'>): number {
  return turn.surfaces.reduce(
    (count, surface) =>
      surface.type === 'imessage_notifications' ? count + surface.notifications.length : count,
    0
  );
}

/** How many DMs a beat arrives with: a count only, never who or what. */
export function dmsIn(turn: Pick<TurnWithChoices, 'surfaces'>): number {
  return turn.surfaces.reduce(
    (count, surface) => (surface.type === DM_TYPE ? count + surface.messages.length : count),
    0
  );
}

/**
 * What the reply's notification says: its texts counted ("2 new texts in
 * your story."), or, for a reply in DMs, its messages ("2 new messages"), so
 * it never says texts for a conversation that was never texts. No name.
 */
export function replyArrivedMessage(turn: Pick<TurnWithChoices, 'surfaces'>): PushMessage {
  const texts = textsIn(turn);
  const dms = dmsIn(turn);
  if (texts === 0 && dms > 0) {
    return {
      title: dms === 1 ? '1 new message in your story.' : `${dms} new messages in your story.`,
      body: 'they’re waiting on your answer.',
    };
  }
  return newTextsMessage(texts);
}

/**
 * "2 new texts in your story." Once per reply: the row is claimed before the
 * send, as the push sweep does, and given back if nothing arrived.
 */
async function announce(
  userId: string,
  pushEnabled: boolean,
  turn: TurnWithChoices,
  message: PushMessage = replyArrivedMessage(turn)
) {
  if (!pushEnabled || env.PUSH_ENABLED !== 'true' || !apnsConfigured()) return false;

  const [claimed] = await db
    .insert(pushSends)
    .values({ userId, kind: 'reply_arrived', anchorTurnId: turn.id, ordinal: 0 })
    .onConflictDoNothing()
    .returning({ id: pushSends.id });
  if (!claimed) return false;

  const sent = await sendToUser(userId, message, 'reply_arrived');
  if (sent.delivered === 0) {
    await db.delete(pushSends).where(eq(pushSends.id, claimed.id));
    return false;
  }
  await withIosClient(() =>
    track(userId, { name: 'push_sent', properties: { kind: 'reply_arrived' } })
  );
  return true;
}
