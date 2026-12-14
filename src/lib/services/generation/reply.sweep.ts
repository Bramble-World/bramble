import { and, asc, eq, gt, isNotNull, isNull, lte } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import { pushDevices, pushSends, storylineSessions, storyTurns, users } from '@/db/schema/tables';
import type { Generator } from '@/lib/ai';
import { TURN_DEADLINE_MS, withDeadline } from '@/lib/ai/deadline';
import { failureFields } from '@/lib/ai/failure';
import { track } from '@/lib/analytics/analytics';
import { withIosClient } from '@/lib/analytics/client-context';
import { apnsConfigured } from '../push/apns';
import {
  inGoodMoment,
  newTextsMessage,
  nextGoodMoment,
  windowProperties,
  type PlayWindow,
} from '../push/push.policy';
import { pushTimingFor } from '../push/play-window';
import { ownStoryWaitsAtBreak } from '../pool/next.service';
import { dropMorningText, SEEN_EVERY_MS } from '../sessions/sessions.writer';
import type { UserRole } from '../users/users.types';
import { assembleStorylineContext } from './context.reader';
import { contextAsOf } from './playhead';
import {
  carriesMorningText,
  firstSurfaceOf,
  morningTextMessage,
  MORNING_KIND,
} from './morning-text';
import { mayReplaceBeat, reachOutSenderFor, type ReachOutReason } from './reach-out';
import { sendToUser } from '../push/push.service';
import * as sessionReader from '../sessions/sessions.reader';
import { energyFor } from '../sessions/energy.service';
import type { TurnWithChoices } from '../sessions/sessions.types';
import type { PushMessage } from '../push/push.types';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import { SetAsideLostError } from '@/lib/utils/errors';
import { sweepAction, type ReplyLater } from './pauses';
import { advanceSession } from './turns.service';

/** At most this many replies a run. Usually a handful. */
const LIMIT = 30;
/** At most this many held notifications looked at a run. */
const HELD_LIMIT = 100;

/**
 * Writes the replies that have come due, and says so by notification (the
 * story texts you; pauses.ts). Every five minutes.
 *
 * A reply is the next beat, written the ordinary way (`advanceSession`): it
 * spends a point of battery, and settles what the last choice changed first.
 * One that finds the reader out of battery waits for the next run with some.
 * The story keeps its own time (2026-12-08): a reply is written when it's
 * due, night or day, and only its notification waits for a good moment, the
 * reader's play window (`announce`, `nextGoodMoment`); a held one goes from
 * a later run (`sendHeldPushes`), unless the reader has been back since.
 * A reader who asked for it once it was due already has it: the open turn
 * cleared the due time, and nothing is sent. An open turn with the stamp still
 * set is a beat written during the wait (`PAUSE_STORY_GOES_ON`): set aside for
 * the reply if the reader is away from it, otherwise the reply follows their
 * answer to it (`sweepAction`).
 *
 * A morning text (morning-text.ts) is written here too, its own way
 * (`deliverMorningText`): free, but waiting while there's no battery,
 * setting aside a beat the player left open as a reply does, announced as
 * "you've got a reply" or "a new text" when that's what was written. A
 * reach-out (reach-out.ts) is the same thing for a player past their first
 * week, and takes the same way: its `reason` (a code, never who) goes on
 * `reply_arrived` and `push_sent`.
 */
export async function sweepReplies(
  deps: { generator?: Generator; now?: Date; limit?: number } = {}
): Promise<Record<string, number>> {
  const now = deps.now ?? new Date();
  // A test's fixed time, or the real one read again: a long run's last
  // notification is timed by when it goes, not when the run began.
  const clock = () => deps.now ?? new Date();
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
    held: 0,
    noBattery: 0,
    failed: 0,
    waiting: 0,
    setAside: 0,
    setAsideLost: 0,
    morningWritten: 0,
    morningNotified: 0,
    morningSetAside: 0,
    morningPresent: 0,
    morningSetAsideLost: 0,
    morningDropped: 0,
    morningHeld: 0,
    morningNoBattery: 0,
    morningFailed: 0,
    heldSent: 0,
    heldSkipped: 0,
    heldWaiting: 0,
    heldFailed: 0,
  };

  // Notifications held for the reader's window, before this run's new ones.
  // Never stops the replies: a failure is counted, and they run all the same.
  try {
    Object.assign(result, await sendHeldPushes(deps.now));
  } catch (error) {
    console.warn(JSON.stringify({ event: 'held_push_failed', ...failureFields(error) }));
    result.heldFailed += 1;
  }

  for (const reply of due) {
    // A morning text (morning-text.ts) has its own ways: free, but waiting
    // for battery, and setting aside a beat left open whatever the switch.
    if (reply.kind === MORNING_KIND) {
      for (const outcome of await deliverMorningText(reply, now, deps.generator, clock)) {
        result[outcome] += 1;
      }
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
      // The reader answered the beat it was to set aside, or came back to it,
      // meanwhile (`openTurn` reads both again under the lock): rolled back,
      // and the reply follows their answer, or a later run once they leave.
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

    const announced = await announce(reply.userId, reply.pushEnabled, turn, clock);
    if (announced === 'sent') result.notified += 1;
    if (announced === 'held') result.held += 1;
  }
  return result;
}

type DueRow = {
  sessionId: string;
  userId: string;
  dueAt: Date | null;
  lastActiveAt: Date;
  lastSeenAt: Date | null;
  pushEnabled: boolean;
  role: UserRole;
};

type MorningOutcome =
  | 'morningWritten'
  | 'morningNotified'
  | 'morningSetAside'
  | 'morningPresent'
  | 'morningSetAsideLost'
  | 'morningDropped'
  | 'morningHeld'
  | 'morningNoBattery'
  | 'morningFailed';

/**
 * Writes a morning text that has come due (morning-text.ts), and announces
 * it. Free: it spends no battery, but it waits (like a reply) while the
 * player has none, since the app shows a charging desk then, with nothing
 * lit to open. A beat left open (how most players leave: the app writes the
 * next beat at once) is set aside for it as for a pause's reply
 * (`sweepAction`, pauses.ts), once the player has been away from it
 * `SET_ASIDE_AFTER_MS`, whatever `PAUSE_STORY_GOES_ON` says (a morning text
 * is no pause). A player with it now came back on their own, so it's dropped
 * (`morningPresent`), as it is when they answer it while it's being written
 * (`morningSetAsideLost`: `openTurn` reads again under the lock) and when
 * their own story waits at the break. Its notification says "a reply" or "a new text" only when
 * the beat written really opens with its sender's message; otherwise the
 * usual reply wording. A failure is logged and left due, as a reply's is; it
 * never stops the run. Returns the outcomes to count.
 */
async function deliverMorningText(
  reply: DueRow,
  now: Date,
  generator: Generator | undefined,
  clock: () => Date
): Promise<MorningOutcome[]> {
  try {
    if (await ownStoryWaitsAtBreak(reply.userId, reply.sessionId)) {
      await dropMorningText(db, reply.sessionId);
      return ['morningDropped'];
    }
    const open = await sessionReader.getOpenTurn(db, reply.sessionId);
    const [written] = open
      ? await db
          .select({ at: storyTurns.createdAt, fromSweep: storyTurns.writtenBySweep })
          .from(storyTurns)
          .where(eq(storyTurns.id, open.id))
      : [];
    // When they were last here, read now: the run's own read (`reply`) may be
    // half an hour old by the time this row comes up, and a reader who came
    // back, saw the beat and left since must keep it.
    const [here] = await db
      .select({
        lastActiveAt: storylineSessions.lastActiveAt,
        lastSeenAt: storylineSessions.lastSeenAt,
      })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, reply.sessionId));
    const fresh = { ...reply, ...here };
    const action = sweepAction({
      openTurnAt: written?.at ?? null,
      lastActiveAt: fresh.lastActiveAt,
      lastSeenAt: fresh.lastSeenAt,
      now,
      goesOn: 'on',
    });
    if (action === 'wait') {
      await dropMorningText(db, reply.sessionId);
      return ['morningDropped', 'morningPresent'];
    }
    // The open beat is one the sweep wrote: only an earlier reach-out they
    // still haven't been back to gives way to this one (`mayReplace`).
    // Anything else they were shown stays, and this is dropped. Asked here so
    // no beat is written for nothing, and again when the new one is saved,
    // under the session's lock (`openTurn`), which is what decides.
    const replaces = Boolean(open && written?.fromSweep);
    if (open && replaces && !(await mayReplaceBeat(db, fresh, open.id))) {
      await dropMorningText(db, reply.sessionId);
      return ['morningDropped', 'morningPresent'];
    }
    if ((await energyFor(reply.userId, reply.role)).remaining <= 0) return ['morningNoBattery'];

    // Who it's meant to be from, as `generateTurn` works it out (the open
    // beat is still the latest until the text is saved in its place).
    const sender = await intendedSender(reply.userId, reply.sessionId, now);
    const setAside = action === 'set_aside' && open ? open.id : null;
    let turn: TurnWithChoices;
    try {
      turn = await withDeadline(
        (signal) =>
          advanceSession(reply.userId, reply.sessionId, {
            generator,
            signal,
            dueReply: true,
            ...(setAside ? { setAside } : {}),
          }),
        TURN_DEADLINE_MS
      );
    } catch (error) {
      // They answered the open beat, or came back to it, meanwhile (an
      // earlier reach-out they have now opened the app on included): rolled
      // back, and dropped (their answer drops it too).
      if (error instanceof SetAsideLostError) {
        await dropMorningText(db, reply.sessionId);
        return ['morningDropped', 'morningSetAsideLost'];
      }
      throw error;
    }
    await withIosClient(() =>
      track(reply.userId, {
        name: 'reply_arrived',
        properties: {
          delay: 'tomorrow',
          late_ms: now.getTime() - (reply.dueAt?.getTime() ?? now.getTime()),
          source: 'morning',
          ...(sender ? { reason: sender.reason } : {}),
          // It took the place of an earlier one never opened, which had its own.
          ...(replaces ? { replaces: true as const } : {}),
        },
      })
    );
    const surface = await firstSurfaceOf(db, turn.id);
    const landed = sender !== null && carriesMorningText(surface, sender.conversation.characterId);
    // Said as what was written: DMs are messages (a DM may arrive as texts on
    // an app that can't show them).
    const announced = await announce(
      reply.userId,
      reply.pushEnabled,
      turn,
      clock,
      landed
        ? morningTextMessage(sender.source, surface?.type === DM_TYPE ? 'dms' : 'texts')
        : replyArrivedMessage(turn),
      // Why they texted, only when the beat really is their text.
      landed ? sender.reason : undefined
    );
    return [
      announced === 'sent' ? 'morningNotified' : 'morningWritten',
      ...(announced === 'held' ? (['morningHeld'] as const) : []),
      ...(setAside ? (['morningSetAside'] as const) : []),
    ];
  } catch (error) {
    // Ids and codes only. The due time stays, so the next run tries again.
    console.warn(
      JSON.stringify({
        event: 'morning_text_reply_failed',
        sessionId: reply.sessionId,
        ...failureFields(error),
      })
    );
    return ['morningFailed'];
  }
}

/** The text's sender and why (`reachOutSenderFor`), or null if it can't be read. */
async function intendedSender(userId: string, sessionId: string, now: Date) {
  try {
    const session = await sessionReader.getSession(userId, sessionId);
    if (!session) return null;
    const visible = contextAsOf(
      await assembleStorylineContext(userId, session.storylineId),
      session.playheadOrder
    );
    return await reachOutSenderFor(db, userId, sessionId, visible, session.storylineId, now);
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
 * "2 new texts in your story." Once per reply, at a good moment for the
 * reader (`nextGoodMoment`: their play window, never 00:00–08:00): now, if
 * it is one (`sent`), otherwise held on the beat for a later run (`held`,
 * `sendHeldPushes`). Nothing with notifications off (`none`). `reason`: why
 * someone reached out (reach-out.ts), for `push_sent`; a held one keeps it
 * with its wording.
 */
async function announce(
  userId: string,
  pushEnabled: boolean,
  turn: TurnWithChoices,
  clock: () => Date,
  message: PushMessage = replyArrivedMessage(turn),
  reason?: ReachOutReason
): Promise<'sent' | 'held' | 'none'> {
  if (!pushEnabled || env.PUSH_ENABLED !== 'true' || !apnsConfigured()) return 'none';

  // Read again here, not the run's start: a long run must never send in the floor.
  const now = clock();
  const { timeZone, window } = await pushTimingFor(userId, now);
  const at = nextGoodMoment(now, timeZone, window);
  if (at.getTime() > now.getTime()) {
    await db
      .update(storyTurns)
      .set({ pushHeldUntil: at, pushHeldMessage: { ...message, ...(reason ? { reason } : {}) } })
      .where(eq(storyTurns.id, turn.id));
    return 'held';
  }
  return (await sendReplyArrived(userId, turn.id, message, now, timeZone, window, reason)) ===
    'sent'
    ? 'sent'
    : 'none';
}

/**
 * Sends `reply_arrived` for this beat, once: the row is claimed before the
 * send, as the push sweep does, and given back if nothing arrived
 * (`failed`). `taken` when it had already gone.
 */
async function sendReplyArrived(
  userId: string,
  turnId: string,
  message: PushMessage,
  now: Date,
  timeZone: string,
  window: PlayWindow | null,
  reason?: ReachOutReason
): Promise<'sent' | 'taken' | 'failed'> {
  const [claimed] = await db
    .insert(pushSends)
    .values({ userId, kind: 'reply_arrived', anchorTurnId: turnId, ordinal: 0 })
    .onConflictDoNothing()
    .returning({ id: pushSends.id });
  if (!claimed) return 'taken';

  const sent = await sendToUser(
    userId,
    { title: message.title, body: message.body },
    'reply_arrived'
  );
  if (sent.delivered === 0) {
    await db.delete(pushSends).where(eq(pushSends.id, claimed.id));
    return 'failed';
  }
  await withIosClient(() =>
    track(userId, {
      name: 'push_sent',
      properties: {
        kind: 'reply_arrived',
        ...windowProperties(now, timeZone, window),
        ...(reason ? { reason } : {}),
      },
    })
  );
  return 'sent';
}

/**
 * The `reply_arrived` notifications held for the reader's window that are due
 * now. Each is taken off its beat first (so a repeated run never sends it
 * twice), then dropped when the reader has been back since the beat was
 * written (an answer, a read of the story, or the app opening: the beat
 * answered or set aside, the session's `lastActiveAt` or `lastSeenAt`, or a
 * push device's `lastSeenAt` after it), when notifications are off, or when
 * the story has been shelved or dropped since (one the beat ended is still
 * told, as it was when sent at once); held again if the run
 * comes outside a good moment (a sweep that didn't run for hours); and sent
 * otherwise. One that doesn't arrive (`heldFailed`) is held again for the
 * next run, once (`retried` on the message); after that, the beat is there.
 * `now` is a test's fixed clock; without it the time is read again for each.
 */
export async function sendHeldPushes(
  fixedNow?: Date,
  limit = HELD_LIMIT
): Promise<{ heldSent: number; heldSkipped: number; heldWaiting: number; heldFailed: number }> {
  const result = { heldSent: 0, heldSkipped: 0, heldWaiting: 0, heldFailed: 0 };
  if (env.PUSH_ENABLED !== 'true' || !apnsConfigured()) return result;
  const clock = () => fixedNow ?? new Date();
  const now = clock();

  const held = await db
    .select({
      id: storyTurns.id,
      at: storyTurns.pushHeldUntil,
      message: storyTurns.pushHeldMessage,
    })
    .from(storyTurns)
    .where(and(isNotNull(storyTurns.pushHeldUntil), lte(storyTurns.pushHeldUntil, now)))
    .orderBy(asc(storyTurns.pushHeldUntil))
    .limit(limit);

  for (const { id, at, message } of held) {
    try {
      // Taken first, so two runs never both send it.
      const [taken] = await db
        .update(storyTurns)
        .set({ pushHeldUntil: null, pushHeldMessage: null })
        .where(and(eq(storyTurns.id, id), eq(storyTurns.pushHeldUntil, at!)))
        .returning({
          id: storyTurns.id,
          sessionId: storyTurns.sessionId,
          createdAt: storyTurns.createdAt,
          selectedChoiceId: storyTurns.selectedChoiceId,
          setAsideAt: storyTurns.setAsideAt,
        });
      if (!taken) continue;

      const [session] = await db
        .select({
          userId: storylineSessions.userId,
          lastActiveAt: storylineSessions.lastActiveAt,
          lastSeenAt: storylineSessions.lastSeenAt,
          shelvedAt: storylineSessions.shelvedAt,
          droppedAt: storylineSessions.droppedAt,
          pushEnabled: users.pushEnabled,
        })
        .from(storylineSessions)
        .innerJoin(users, eq(users.id, storylineSessions.userId))
        .where(eq(storylineSessions.id, taken.sessionId));
      const since = taken.createdAt;
      const [opened] = session
        ? await db
            .select({ id: pushDevices.id })
            .from(pushDevices)
            .where(and(eq(pushDevices.userId, session.userId), gt(pushDevices.lastSeenAt, since)))
            .limit(1)
        : [];
      const back =
        taken.selectedChoiceId !== null ||
        taken.setAsideAt !== null ||
        !session ||
        session.lastActiveAt.getTime() > since.getTime() ||
        // `markSeen` writes at most once a minute: a read just after the beat
        // landed may have left the stamp up to a minute before it.
        (session.lastSeenAt?.getTime() ?? 0) > since.getTime() - SEEN_EVERY_MS ||
        opened !== undefined;
      if (
        back ||
        !session.pushEnabled ||
        session.shelvedAt !== null ||
        session.droppedAt !== null ||
        !message
      ) {
        result.heldSkipped += 1;
        continue;
      }

      const current = clock();
      const { timeZone, window } = await pushTimingFor(session.userId, current);
      if (!inGoodMoment(current, timeZone, window)) {
        await db
          .update(storyTurns)
          .set({
            pushHeldUntil: nextGoodMoment(current, timeZone, window),
            pushHeldMessage: message,
          })
          .where(eq(storyTurns.id, id));
        result.heldWaiting += 1;
        continue;
      }
      const outcome = await sendReplyArrived(
        session.userId,
        id,
        message,
        current,
        timeZone,
        window,
        message.reason
      );
      if (outcome === 'sent') result.heldSent += 1;
      else if (outcome === 'taken') result.heldSkipped += 1;
      else {
        result.heldFailed += 1;
        // Nothing arrived: once more on the next run, then never.
        if (!message.retried) {
          await db
            .update(storyTurns)
            .set({ pushHeldUntil: current, pushHeldMessage: { ...message, retried: true } })
            .where(eq(storyTurns.id, id));
        }
      }
    } catch (error) {
      // Ids and codes only.
      console.warn(
        JSON.stringify({ event: 'held_push_failed', turnId: id, ...failureFields(error) })
      );
      result.heldFailed += 1;
    }
  }
  return result;
}
