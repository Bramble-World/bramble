import { createHash } from 'node:crypto';
import { and, desc, eq, gte, isNotNull, min } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  pushDevices,
  storylineSessions,
  storyTurns,
  turnSurfaces,
  users,
} from '@/db/schema/tables';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import { IMESSAGE_TYPE } from '@/lib/surfaces/imessage.surface';
import type { Executor } from '../executor';
import * as sessionReader from '../sessions/sessions.reader';
import * as userReader from '../users/users.reader';
import { atLocal, localHour, localParts } from '@/lib/utils/local-time';
import { playWindowFor } from '../push/play-window';
import { LATEST_MOMENT, windowOpensAt, type PlayWindow } from '../push/push.policy';
import type { StoryPhase } from './story-phase';

/**
 * The story texts you (the user's calls, 2026-11-25): a beat may end with
 * someone replying later, in real time. The reader answers; the next beat is
 * not written until the reply is due, and then the reply sweep writes it and
 * sends a notification. No skip: the wait is the point.
 *
 * The server decides which beat pauses, by `pausesAllowed`: once the reader
 * has played a good session (`PAUSE_MIN_BEATS` beats in a day), at most once a
 * day, never in the first story, never in a story's first three beats
 * (`PAUSE_FROM_BEAT`; 2026-12-07: a countdown started a pool story at 3:52 am
 * and it paused on its first beat), never as the story closes, and never on the
 * reader's first day (2026-12-07: onboarding's 5 beats in 2 minutes met the
 * day's minimum at once, and a new player was paused 15 minutes after
 * installing). The first day runs from their earliest beat on any story,
 * guest beats included: a guest's sessions keep their turns' `created_at`
 * when they're claimed, whether the guest row becomes the account or is
 * merged into an older one, where the account's own `created_at` would
 * be wrong. That beat's
 * prompt tells the model it pauses (someone texting goes quiet), and the model
 * picks how long (`replyLater`). Until 2026-11-29 the model was only told it
 * *may* pause, and it took fewer than 1 in 100 beats it was offered; if it
 * still writes `none`, the next allowed beat tries again (`PAUSES_RULE`).
 *
 * The reply comes in the app the conversation was in (2026-12-04): a beat of
 * texts pauses on texts, a beat of DMs on DMs, and the reply is written in the
 * same app from the same person (`pausedConversation`). The paused beat itself
 * is what remembers it: a DM beat is only ever written for a request from an
 * app that shows DMs, for a reader `PHONE_APPS` covers, so it records that
 * decision, made while there was a request. The reply sweep has none, and
 * trusts it; anything that no longer holds then (the switch, the account) puts
 * the reply back on texts (`generateTurn`).
 *
 * The wait is part of the story (2026-12-07, the user's call, after 67% of
 * paused players tapped a dead desk; `PAUSE_STORY_GOES_ON`, on by default):
 * only the paused person goes quiet. While the reply is pending, `POST .../turn`
 * writes the next beat as normal (no 409 REPLY_PENDING, no `waiting`), and
 * those beats are told who hasn't replied (never write them texting or
 * appearing; the story moves on through the rest of the reader's life). They
 * never pause again (`replyPending` in `pausesAllowed`). The first beat written
 * once the reply is due is the reply, its prompt holding the beats written
 * meanwhile. The story can't end while a reply is pending (`phaseWhileReplyPending`):
 * at its last beat the reply is brought forward (`replyIsDue`), and it may end
 * after. An episode can still end during the wait, on the silence; a reply
 * that is an episode's first beat opens it from the hook.
 *
 * The sweep writes a due reply between beats. With a beat written during the
 * wait sitting unanswered (`sweepAction`): a reader away from it for 10
 * minutes has it set aside (`story_turns.set_aside_at`, marked in the
 * transaction that writes the reply) and the reply written in its place, with
 * the notification. Marked, never deleted: its battery, `beat_played`, plans,
 * reports and delivered crossings stand, but it is no longer the open turn,
 * nor in history or the model's context (invariants.md §4). A reader still
 * with it gets the reply as the beat after their next answer, with no
 * notification. `off` is the old block: nothing written until the reply is
 * due, and the sweep writes it.
 *
 * The morning text (morning-text.ts) rides the same stamp, `reply_due_kind`
 * `morning`, for new players who left their story: none of the above applies
 * to it (it is dropped if they come back first, and is free) but the set
 * aside, which it shares (`sweepAction`).
 */

/** Which pause rule a beat ran under, on `beat_played` while the test runs: read the test from its start. */
export const PAUSES_RULE = 'required' as const;

export const REPLY_LATER = ['soon', 'tonight', 'tomorrow'] as const;
export type ReplyLater = (typeof REPLY_LATER)[number];

/** The first beat of a story that may pause: never its first three. */
export const PAUSE_FROM_BEAT = 4;

/** How long after their first beat a reader may first be paused. */
export const PAUSE_FIRST_DAY_MS = 24 * 60 * 60 * 1000;

/** Beats played in the last 24 hours before a pause may come. */
export const PAUSE_MIN_BEATS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Without a play window, `tomorrow` lands near when the reader usually plays, within these hours. */
const USUAL_EARLIEST = 10;
const USUAL_LATEST = 20;
const USUAL_DEFAULT = 10;

export type PausesRollout = 'admins' | 'test' | 'on' | 'off';
export type PausesArm = 'pauses' | 'none';

/** Half of players, fixed by their id. Its own salt, so it's independent of other tests. */
export function pausesArm(userId: string): PausesArm {
  return createHash('sha256').update(`pauses:${userId}`).digest()[0] % 2 === 0 ? 'pauses' : 'none';
}

/** Whether this reader gets pauses at all under the rollout. Admins always do, unless off. */
export function inPauses(userId: string, admin: boolean, rollout: PausesRollout): boolean {
  if (rollout === 'off') return false;
  if (admin || rollout === 'on') return true;
  return rollout === 'test' && pausesArm(userId) === 'pauses';
}

export type PauseFacts = {
  inFeature: boolean;
  /**
   * The first story's gates hold (`firstStoryGatesHold`): the story was written
   * from a scripted opening, and isn't past episode 1 of a first season.
   */
  firstStory: boolean;
  /** Paid beats in the last 24 hours, the one about to be written not counted. */
  beatsInDay: number;
  /** A beat that paused was written in the last 24 hours. */
  pausedInDay: boolean;
  phase: StoryPhase;
  /** A reply from an earlier pause is still pending in this playthrough. */
  replyPending?: boolean;
  /** How long ago the reader's first beat on any story was written, in ms; null before any. */
  sinceFirstBeatMs: number | null;
  /** The beat about to be written in this story, 1-based, set-aside beats not counted. */
  beatInStory: number;
};

/** Whether the beat about to be written may pause. Pure, so every rule is testable. */
export function pausesAllowed(facts: PauseFacts): boolean {
  return (
    facts.inFeature &&
    !facts.firstStory &&
    facts.phase === 'open' &&
    facts.beatsInDay >= PAUSE_MIN_BEATS &&
    !facts.pausedInDay &&
    !facts.replyPending &&
    facts.beatInStory >= PAUSE_FROM_BEAT &&
    facts.sinceFirstBeatMs !== null &&
    facts.sinceFirstBeatMs >= PAUSE_FIRST_DAY_MS
  );
}

// ── The story goes on ────────────────────────────────────────────────────────

export type StoryGoesOn = 'on' | 'off';

/** Whether a pending reply, not yet due, refuses the next beat: only with the switch off. */
export function replyBlocks(goesOn: StoryGoesOn): boolean {
  return goesOn === 'off';
}

/**
 * Whether the beat about to be written is the pending reply: once it's due, or
 * brought forward because the story has reached the beat it must end on. Off
 * the switch, any beat written while one is owed is it (the block let none
 * through before it was due).
 */
export function replyIsDue(input: {
  dueAt: Date;
  now: Date;
  phase: StoryPhase;
  goesOn: StoryGoesOn;
}): boolean {
  if (input.goesOn === 'off') return true;
  return input.dueAt.getTime() <= input.now.getTime() || input.phase === 'must_end';
}

/**
 * The story can't end while a reply is pending: the beats during the wait, and
 * the reply itself, are written as the story's open middle. The beat after the
 * reply has its real phase again.
 */
export function phaseWhileReplyPending(
  phase: StoryPhase,
  pending: boolean,
  goesOn: StoryGoesOn
): StoryPhase {
  return pending && goesOn === 'on' ? 'open' : phase;
}

/** How long the reader must have been away from an open beat for a due reply to set it aside. */
export const SET_ASIDE_AFTER_MS = 10 * MINUTE_MS;

/**
 * What the reply sweep does with a due reply. Between beats it writes it (and
 * notifies). With a beat open, it was written during the wait. Off the switch,
 * the reply waits for the reader's answer to it. On it, a reader away from it
 * for `SET_ASIDE_AFTER_MS` (no answer, beat or read since: the latest of the
 * beat's writing, the session's last answer and its last read) has it set aside, and the reply written in its place and
 * notified (`set_aside`). A reader still with it gets the reply as the beat
 * after their next answer, written by their request, with no notification.
 */
export function sweepAction(input: {
  openTurnAt: Date | null;
  lastActiveAt: Date;
  /** When the reader last read the playthrough (`markSeen`), or null. */
  lastSeenAt?: Date | null;
  now: Date;
  goesOn: StoryGoesOn;
}): 'write' | 'wait' | 'set_aside' {
  if (!input.openTurnAt) return 'write';
  // Off the switch, the open beat is one written during the wait while it was
  // on (off clears the stamp on any beat): the reply follows the reader's
  // answer to it (`replyIsDue` is true when off), never dropped.
  if (input.goesOn === 'off') return 'wait';
  const lastSeen = Math.max(
    input.openTurnAt.getTime(),
    input.lastActiveAt.getTime(),
    input.lastSeenAt?.getTime() ?? 0
  );
  return input.now.getTime() - lastSeen >= SET_ASIDE_AFTER_MS ? 'set_aside' : 'wait';
}

/** Beats written after the beat that paused (at `pausedOrder`): the beats during the wait. */
export function beatsSincePause(
  turns: ReadonlyArray<{ turnOrder: number }>,
  pausedOrder: number | null
): number {
  if (pausedOrder === null) return 0;
  return turns.filter((turn) => turn.turnOrder > pausedOrder).length;
}

// ── Time ─────────────────────────────────────────────────────────────────────

export { localDate, localHour } from '@/lib/utils/local-time';

/**
 * When a `tomorrow` reply lands, as the time of day it's at: the reader's
 * play window (push.policy.ts, `playWindowOf`) when it's known, where it
 * opens (`windowOpensAt`: a window in the 00:00–08:00 floor at its nearest
 * edge); otherwise their usual hour (`usualHourOf`, 10:00–20:00), as before
 * the window.
 */
export type UsualTime = { window: PlayWindow | null; usualHour: number };

/**
 * When a reply of this kind is due, from `now`:
 *
 * - `soon`: 30–90 minutes;
 * - `tonight`: 2–4 hours;
 * - `tomorrow`: where the reader's play window opens on the day after their
 *   play day, within half an hour and never past `LATEST_MOMENT` (23:50). A
 *   play day ends at 04:00 (`PLAY_DAY_ENDS`), not midnight, so a night owl
 *   answering at 00:30 is still on yesterday, and hears that evening rather
 *   than two days on. Without a window, the next local day at their usual
 *   hour, within half an hour, as before.
 *
 * The story keeps its own time (2026-12-08, the user's call): a reply due in
 * the night is written then, so it's there if the reader looks, and only its
 * notification waits for a good moment (`nextGoodMoment`, reply.sweep.ts).
 * Until then one due 22:00–09:00 moved to 09:00–09:30.
 */
export function replyDueAt(
  kind: ReplyLater,
  now: Date,
  timeZone: string,
  usual: UsualTime,
  random: () => number = Math.random
): Date {
  if (kind === 'soon') {
    return new Date(now.getTime() + 30 * MINUTE_MS + random() * 60 * MINUTE_MS);
  }
  if (kind === 'tonight') {
    return new Date(now.getTime() + 2 * HOUR_MS + random() * 2 * HOUR_MS);
  }
  const today = localParts(now, timeZone);
  const opens = usual.window ? windowOpensAt(usual.window) : usual.usualHour * 60;
  const minute = Math.min(LATEST_MOMENT, opens + Math.floor(random() * 30));
  const ahead = usual.window && today.hour < PLAY_DAY_ENDS ? 0 : 1;
  return atLocal(timeZone, today.year, today.month, today.day + ahead, 0, minute);
}

/** The local hour a player's day ends for a `tomorrow` reply with a play window. */
export const PLAY_DAY_ENDS = 4;

/** The median of these local hours, kept within the hours a `tomorrow` reply may land. */
export function usualHourOf(hours: number[]): number {
  if (!hours.length) return USUAL_DEFAULT;
  const sorted = [...hours].sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  return Math.min(USUAL_LATEST, Math.max(USUAL_EARLIEST, median));
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * The reader's time zone: the one the app last sent with a request
 * (`users.time_zone`, time-zone.ts), else their most recently seen push
 * device's, else UTC. One source for when replies, morning texts and
 * reach-outs are due, when their notifications go (`pushTimingFor`), and the
 * real time a server-written beat shows (stage 2: the reply sweep read the
 * device's and the calendar the account's).
 */
export async function timeZoneOf(tx: Executor, userId: string): Promise<string> {
  return (await knownTimeZoneOf(tx, userId)) ?? 'UTC';
}

/** `timeZoneOf`, or null when neither the account nor a device has said. */
export async function knownTimeZoneOf(tx: Executor, userId: string): Promise<string | null> {
  const [account] = await tx
    .select({ timeZone: users.timeZone })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (account?.timeZone) return account.timeZone;
  const [device] = await tx
    .select({ timeZone: pushDevices.timeZone })
    .from(pushDevices)
    .where(eq(pushDevices.userId, userId))
    .orderBy(desc(pushDevices.lastSeenAt))
    .limit(1);
  return device?.timeZone ?? null;
}

/**
 * The local hours of the reader's beats over the last week: the ones they
 * asked for. A beat the reply sweep wrote on its own time (a pause's reply, a
 * morning text, a reach-out, standing or since replaced) says when the server
 * wrote, not when they play, and would pull the next one toward itself. A
 * beat of their own set aside later still counts: they were playing then.
 */
async function recentBeatHours(tx: Executor, userId: string, timeZone: string): Promise<number[]> {
  const rows = await tx
    .select({ at: storyTurns.createdAt })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(storyTurns.writtenBySweep, false),
        gte(storyTurns.createdAt, new Date(Date.now() - 7 * DAY_MS))
      )
    );
  return rows.map((row) => localHour(row.at, timeZone));
}

/** When the reply to an answered beat of this kind is due for this reader. */
export async function dueFor(
  tx: Executor,
  userId: string,
  kind: ReplyLater,
  now = new Date()
): Promise<Date> {
  const timeZone = await timeZoneOf(tx, userId);
  if (kind !== 'tomorrow') return replyDueAt(kind, now, timeZone, NO_USUAL_TIME);
  const window = await playWindowFor(tx, userId, timeZone, now);
  const usualHour = window
    ? USUAL_DEFAULT
    : usualHourOf(await recentBeatHours(tx, userId, timeZone));
  return replyDueAt(kind, now, timeZone, { window, usualHour });
}

/** For `soon` and `tonight`, which never read it. */
const NO_USUAL_TIME: UsualTime = { window: null, usualHour: USUAL_DEFAULT };

/** `pausesAllowed`'s facts for the beat about to be written, read from the database. */
export async function pauseFactsFor(
  userId: string,
  story: { firstStory: boolean },
  phase: StoryPhase,
  rollout: PausesRollout = env.PAUSES_ROLLOUT,
  replyPending = false,
  beatInStory = 1
): Promise<PauseFacts> {
  const admin = await userReader.isAdmin(userId);
  const since = new Date(Date.now() - DAY_MS);
  const [{ used }, [paused], [first]] = await Promise.all([
    sessionReader.turnsCreatedSince(userId, since),
    db
      .select({ id: storyTurns.id })
      .from(storyTurns)
      .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
      .where(
        and(
          eq(storylineSessions.userId, userId),
          isNotNull(storyTurns.replyLater),
          gte(storyTurns.createdAt, since)
        )
      )
      .limit(1),
    // Their first beat on any story, guest beats claimed with the account included.
    db
      .select({ at: min(storyTurns.createdAt) })
      .from(storyTurns)
      .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
      .where(eq(storylineSessions.userId, userId)),
  ]);
  return {
    inFeature: inPauses(userId, admin, rollout),
    firstStory: story.firstStory,
    beatsInDay: used,
    pausedInDay: paused !== undefined,
    phase,
    replyPending,
    beatInStory,
    sinceFirstBeatMs: first?.at ? Date.now() - new Date(first.at).getTime() : null,
  };
}

/** The `pauses_arm` and `pauses_rule` analytics properties: only while the 50/50 test runs, and not for admins. */
export async function pausesArmProperty(
  userId: string,
  rollout: PausesRollout = env.PAUSES_ROLLOUT
): Promise<{ pauses_arm?: PausesArm; pauses_rule?: typeof PAUSES_RULE }> {
  if (rollout !== 'test' || (await userReader.isAdmin(userId))) return {};
  return { pauses_arm: pausesArm(userId), pauses_rule: PAUSES_RULE };
}

// ── The paused conversation ──────────────────────────────────────────────────

/** Which app a paused conversation was in, and so which its reply comes in. */
export type ReplyChannel = 'texts' | 'dms';

/** Who the reader is waiting on, and in which app. */
export type PausedConversation = { channel: ReplyChannel; characterId: string };

/**
 * The conversation a paused beat was: its first surface's app, and the sender
 * of its newest message (texts are stored newest first; a DM has one sender).
 * Null for a beat with neither (a plain beat that paused): its reply then
 * names no app.
 */
export function pausedConversationOf(
  surface: { type: string; payload: unknown } | undefined
): PausedConversation | null {
  if (!surface) return null;
  if (surface.type === DM_TYPE) {
    const characterId = (surface.payload as { characterId?: unknown }).characterId;
    return typeof characterId === 'string' ? { channel: 'dms', characterId } : null;
  }
  if (surface.type === IMESSAGE_TYPE) {
    const newest = (surface.payload as { notifications?: Array<{ characterId?: unknown }> })
      .notifications?.[0]?.characterId;
    return typeof newest === 'string' ? { channel: 'texts', characterId: newest } : null;
  }
  return null;
}

/**
 * The conversation the reply owed in this playthrough answers: the newest
 * beat that paused (`reply_later`), read for its first surface. Null when none
 * did, or it carried no messages.
 */
export async function pausedConversation(
  tx: Executor,
  sessionId: string
): Promise<PausedConversation | null> {
  const [row] = await tx
    .select({ type: turnSurfaces.type, payload: turnSurfaces.payload })
    .from(storyTurns)
    .innerJoin(
      turnSurfaces,
      and(eq(turnSurfaces.turnId, storyTurns.id), eq(turnSurfaces.position, 0))
    )
    .where(and(eq(storyTurns.sessionId, sessionId), isNotNull(storyTurns.replyLater)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  return pausedConversationOf(row);
}

/** The position of the newest beat that paused in this playthrough, or null. */
export async function pausedTurnOrder(tx: Executor, sessionId: string): Promise<number | null> {
  const [row] = await tx
    .select({ turnOrder: storyTurns.turnOrder })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, sessionId), isNotNull(storyTurns.replyLater)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  return row?.turnOrder ?? null;
}
