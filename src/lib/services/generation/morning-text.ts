import { noDashes } from '@/lib/ai/noDashes';
import { and, desc, eq, gt, isNotNull, isNull, ne } from 'drizzle-orm';
import { storyTurns, turnChoices, turnSurfaces } from '@/db/schema/tables';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import { IMESSAGE_TYPE, MAX_NOTIFICATIONS } from '@/lib/surfaces/imessage.surface';
import type { PushMessage } from '../push/push.types';
import type { Executor } from '../executor';
import {
  localDate,
  pausedConversationOf,
  type PausedConversation,
  type ReplyChannel,
} from './pauses';

/**
 * The morning text (the user's calls, 2026-12-08): a new player who leaves
 * their story hears from it the next day. New players came back the
 * next day at about 8%, and once they left nothing in the story happened
 * while they were away; a reply that comes later, with its `reply_arrived`
 * notification, was opened about 26% of the time against about 4% for "story
 * waiting". Pauses (pauses.ts) are never on a first day, in a first story or
 * before 6 beats in a day, so new players never got one.
 *
 * Set when the player leaves (`sweepMorningTexts`, run with the reply sweep):
 * a signed-up player in their first `MORNING_TEXT_DAYS` days (from their
 * earliest beat on any story, as pauses count it), away from their current
 * story for `MORNING_TEXT_AWAY_MS`, between beats (an episode break
 * included) or with a beat left open and unanswered, and no reply already
 * owed, at most once a local day. The open beat is the usual case: the app
 * writes the next beat as soon as a choice is answered, so most players
 * leave one waiting (2026-12-08, when the first sweeps found 3 players and
 * then none). The session's `reply_due_at` is set for tomorrow when they
 * usually play (`dueFor`: where their play window opens, or without one
 * their usual hour), with `reply_due_kind` `morning` (`MORNING_KIND`), and `morning_text_due_at`
 * records when it lands, for the once-a-day rule. A player out of battery
 * gets it no sooner than their next point back (`morningDueAt`).
 *
 * Who texts (`morningSourceOf`, `firstTexterOf`, and since reach-outs
 * `reachOutSenderFor`, reach-out.ts): when the beat they last
 * answered was someone's texts or DMs and the choice they picked texted back
 * (it had a `reply`), that person replies, in the same app (`reply`). When
 * the beat left open is someone's texts or DMs, that person texts again, in
 * the same app (`follow_up`: "you there?"). Otherwise (an action, a plain
 * beat, or an episode break) the next beat opens with a text from the most
 * involved of their main cast in this story (`first_text`).
 *
 * Delivered by the reply sweep like any due reply, but free: it spends no
 * battery. It still waits while the player has none, since the app shows a
 * charging desk with nothing to open then. With a beat still open, it is set
 * aside for the morning text as for a pause's reply (pauses.ts,
 * `sweepAction`, read again under the lock when it's saved), once the player
 * has been away from it 10 minutes; never a story's first beat, nor a beat
 * the sweep wrote (`writtenBySweep`: a pause's reply or a morning text,
 * whatever became of its notification). A player with it then, one who answers it,
 * or one who reads the story before it's due (`GET /world`, `GET
 * /sessions/{id}`) came back on their own: dropped. A `follow_up` repeats
 * what went unanswered in its own beat (`messagesFrom`), as the set-aside
 * beat is in no history and no thread. Its notification never names
 * anyone (`morningTextMessage`), and says "a reply" or "a new text" only
 * when the beat written really is that (`carriesMorningText`). A player who asks for a beat before it's due
 * came back on their own: it's dropped (`morningOnRequest`), and a real
 * pause's ways (`waitingOn`, the story going on around the wait, the 409)
 * never apply to it.
 *
 * Since reach-outs (reach-out.ts, stage 2 unit 2) this is the path every
 * server-written text takes, for every signed-up player, not only new ones:
 * the first week no longer decides whether one is set, only who may send it
 * when the player has no main cast yet (`first_text`). When one is set is
 * `reachOutDay` (days 1, 3 and 7 away), and who sends it `reachOutSenderFor`,
 * which starts from this file's `reply` and `follow_up`.
 */

export const MORNING_KIND = 'morning' as const;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Away from the story this long, between beats, before a morning text is set. */
export const MORNING_TEXT_AWAY_MS = 45 * MINUTE_MS;
/**
 * A player's first week, from their earliest beat on any story: while it
 * lasts, someone in their story may text first though no main cast has been
 * judged yet (reach-out.ts).
 */
export const MORNING_TEXT_DAYS = 7;

export type MorningSource = 'reply' | 'follow_up' | 'first_text';

export type MorningFacts = {
  isGuest: boolean;
  /** The current story is still going: not ended, shelved or dropped. */
  storyOpen: boolean;
  /** A reply is already owed in it (a real pause, or a morning text already set). */
  replyOwed: boolean;
  /**
   * Its latest beat (set-aside ones not counted): `answered` (awaiting the
   * next beat, a break included), `open` (left unanswered), or null before any.
   */
  latestBeat: 'answered' | 'open' | null;
  /**
   * Beats answered in the story (set-aside ones not counted). A beat left
   * open needs one before it: a story's first beat is never set aside.
   */
  answeredBeats: number;
  /**
   * The open beat is one the reply sweep wrote (`writtenBySweep`: a pause's
   * reply, or a morning text), whether its notification was sent, held,
   * dropped or never sent: never set aside for another. False for an
   * earlier reach-out the player hasn't been back to, which the next one
   * replaces (`mayReplace`, reach-out.ts).
   */
  openBeatFromSweep: boolean;
  /** The latest of its last answer, its last read and its latest beat's writing. */
  lastActivityAt: Date;
  /** How long ago their first beat on any story was written, in ms; null before any. */
  sinceFirstBeatMs: number | null;
  /**
   * When the last morning text they were given was due, on any story, or
   * null. One dropped before it landed doesn't count (its marker is cleared).
   */
  lastMorningDueAt: Date | null;
  /** When this one would be due (`morningDueAt`). */
  dueAt: Date;
  /**
   * Which reach-out it would be (`reachOutDay`, reach-out.ts): day 1, 3 or 7
   * away, or null when none is due on the day it would land.
   */
  awayDay: 1 | 3 | 7 | null;
  timeZone: string;
  now: Date;
};

/**
 * Whether this player gets a server-written text set now (a morning text, a
 * reach-out): signed up, their story going, nothing owed, away 45 minutes,
 * on a day one is due (`awayDay`), at most one landing a local day, and never
 * over a beat the server wrote that is still waiting unanswered
 * (`openBeatFromSweep`), except an unopened reach-out it replaces. Pure, so every rule is testable.
 */
export function morningTextAllowed(facts: MorningFacts): boolean {
  if (facts.isGuest || !facts.storyOpen || facts.replyOwed || facts.latestBeat === null) {
    return false;
  }
  if (facts.latestBeat === 'open' && (facts.answeredBeats < 1 || facts.openBeatFromSweep)) {
    return false;
  }
  // Never before a first beat; and only on days 1, 3 and 7 away (reach-out.ts).
  if (facts.sinceFirstBeatMs === null || facts.awayDay === null) return false;
  if (facts.now.getTime() - facts.lastActivityAt.getTime() < MORNING_TEXT_AWAY_MS) return false;
  // At most one landing per local day: keyed on the day it lands, not the day
  // it's set, so a text set after midnight, or a day they came back to, never
  // costs them the next one.
  return !(
    facts.lastMorningDueAt &&
    localDate(facts.lastMorningDueAt, facts.timeZone) === localDate(facts.dueAt, facts.timeZone)
  );
}

/**
 * When a morning text is due: the `tomorrow` reply's time (`dueFor`), but
 * never before the player's next point of battery is back when they have
 * none (`resetsAt`). The text itself is free, but the app shows a charging
 * desk at 0%, with nothing lit to open, so it waits for something to play.
 */
export function morningDueAt(
  usual: Date,
  energy: { remaining: number; resetsAt: Date | null }
): Date {
  if (energy.remaining > 0 || !energy.resetsAt) return usual;
  return energy.resetsAt.getTime() > usual.getTime() ? energy.resetsAt : usual;
}

/** Whole days since the player's first beat, 0 on the first: `morning_text_set`'s `day`. */
export function dayOfPlay(sinceFirstBeatMs: number): number {
  return Math.max(0, Math.floor(sinceFirstBeatMs / DAY_MS));
}

/**
 * What a turn request does with a morning text set on the session. Due (or
 * the reply sweep writing it), it's this beat: `write`. Not yet, the player
 * came back on their own: `drop` it, and the beat is an ordinary one. No
 * morning text: `none`.
 */
export function morningOnRequest(input: {
  kind: string | null;
  dueAt: Date | null;
  now: Date;
  dueReply: boolean;
}): 'write' | 'drop' | 'none' {
  if (input.kind !== MORNING_KIND || !input.dueAt) return 'none';
  return input.dueReply || input.dueAt.getTime() <= input.now.getTime() ? 'write' : 'drop';
}

/**
 * The playthrough's latest beat (set-aside ones not counted): whether it's
 * open (unanswered), its first surface, and the reply the picked choice sent.
 */
export type LatestBeat = {
  id: string;
  turnOrder: number;
  open: boolean;
  /** A morning text or reach-out the reply sweep wrote (`storyTurns.reachOut`). */
  reachOut: boolean;
  surface: { type: string; payload: unknown } | undefined;
  /** The chosen choice's `reply` (what the player texted back), or null for an action or open. */
  chosenReply: string | null;
};

/**
 * `reply` when the player texted someone back (the beat was texts or DMs and
 * the choice they picked had a `reply`): that person, in that app.
 * `follow_up` when the beat left open is someone's texts or DMs: that
 * person, in that app, texting again. Otherwise `first_text`.
 */
export function morningSourceOf(
  beat: Pick<LatestBeat, 'open' | 'surface' | 'chosenReply'> | null
):
  | { source: 'reply' | 'follow_up'; conversation: PausedConversation }
  | { source: 'first_text'; conversation: null } {
  const messages = beat?.surface?.type === IMESSAGE_TYPE || beat?.surface?.type === DM_TYPE;
  const conversation =
    beat && messages && (beat.open || beat.chosenReply?.trim())
      ? pausedConversationOf(beat.surface)
      : null;
  if (!beat || !conversation) return { source: 'first_text', conversation: null };
  return { source: beat.open ? 'follow_up' : 'reply', conversation };
}

export type CastCandidate = {
  characterId: string;
  /** Their place in the player's cast (`persons.cast_tier`), null before judged. */
  tier: 'main' | 'supporting' | 'extra' | null;
  /** Beats of this story they've been in so far. */
  involvement: number;
  role: 'protagonist' | 'antagonist' | 'supporting';
};

const TIER_RANK = { main: 0, supporting: 1, null: 2, extra: 3 } as const;
const ROLE_RANK = { protagonist: 0, antagonist: 1, supporting: 2 } as const;

/**
 * Who sends the first text: the player's main cast first, then by how
 * involved they've been in this story, then by their role in it. Tiers are
 * only judged once a story has ended, so in a first week most people have
 * none: they rank between supporting and extra. Null with nobody.
 */
export function firstTexterOf(candidates: readonly CastCandidate[]): string | null {
  const [best] = [...candidates].sort(
    (a, b) =>
      TIER_RANK[a.tier ?? 'null'] - TIER_RANK[b.tier ?? 'null'] ||
      b.involvement - a.involvement ||
      ROLE_RANK[a.role] - ROLE_RANK[b.role]
  );
  return best?.characterId ?? null;
}

/**
 * What the morning text's notification says. Never a name: who it's from
 * stays in the story. Texting again after being left unanswered is a new
 * text, not a reply; in DMs, a new message.
 */
export function morningTextMessage(
  source: MorningSource,
  channel: ReplyChannel = 'texts'
): PushMessage {
  const body = 'they’re waiting on your answer.';
  if (source === 'reply') return { title: 'you’ve got a reply in your story.', body };
  return channel === 'dms'
    ? { title: 'you’ve got a new message in your story.', body }
    : { title: 'you’ve got a new text in your story.', body };
}

/**
 * The messages one person sent on a beat's surface, newest first (texts or
 * DMs, as stored). For `follow_up`: what they sent that went unanswered, which
 * the morning text repeats, as the beat it was on is set aside and seen no more.
 */
export function messagesFrom(
  surface: { type: string; payload: unknown } | undefined,
  characterId: string
): string[] {
  if (surface?.type === DM_TYPE) {
    const payload = surface.payload as {
      characterId?: unknown;
      messages?: Array<{ text?: unknown }>;
    };
    if (payload.characterId !== characterId) return [];
    return (payload.messages ?? []).flatMap((m) => (typeof m.text === 'string' ? [m.text] : []));
  }
  if (surface?.type === IMESSAGE_TYPE) {
    const payload = surface.payload as {
      notifications?: Array<{ characterId?: unknown; text?: unknown }>;
    };
    return (payload.notifications ?? []).flatMap((n) =>
      n.characterId === characterId && typeof n.text === 'string' ? [n.text] : []
    );
  }
  return [];
}

/** How many unanswered messages a follow-up repeats: room is left for at least one new one. */
export const FOLLOW_UP_REPEATS = MAX_NOTIFICATIONS - 1;

/**
 * A `follow_up`'s messages as stored: the new ones the model wrote, then
 * what went unanswered, verbatim, from the same sender, so the conversation
 * reads whole (newest first) though the beat they were on is set aside. The
 * server adds them, never the model: an exact echo of one in what the model
 * wrote is dropped, the new ones are cut to leave room, and the total is at
 * most `MAX_NOTIFICATIONS`. Only when the beat opens with the sender's
 * messages (the newest is theirs); anything else is returned as written.
 */
export function withUnanswered<N extends { senderCharacterId: string; text: string }>(
  notifications: readonly N[],
  from: { handle: string; isSender: (handle: string) => boolean },
  unanswered: readonly string[]
): Array<N | { senderCharacterId: string; text: string }> {
  const repeats = unanswered.slice(0, FOLLOW_UP_REPEATS);
  if (!repeats.length || !notifications[0] || !from.isSender(notifications[0].senderCharacterId)) {
    return [...notifications];
  }
  // Compared without dashes: what the model writes is cleaned of them
  // (noDashes.ts), and a text saved before that may still have one.
  const same = (text: string) => noDashes(text.trim());
  const echoes = new Set(repeats.map(same));
  const fresh = notifications
    .filter((n) => !(from.isSender(n.senderCharacterId) && echoes.has(same(n.text))))
    .slice(0, MAX_NOTIFICATIONS - repeats.length);
  // Everything the model wrote was an echo: nothing new to follow up with.
  if (!fresh.length) return [...notifications];
  return [...fresh, ...repeats.map((text) => ({ senderCharacterId: from.handle, text }))];
}

/**
 * Whether a written beat is the morning text it was meant to be: its first
 * surface is messages whose newest is from the intended sender. Only then
 * does its notification say "a reply" or "a new text".
 */
export function carriesMorningText(
  surface: { type: string; payload: unknown } | undefined,
  characterId: string
): boolean {
  return pausedConversationOf(surface)?.characterId === characterId;
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** A turn's first surface, as stored (characters by id). */
export async function firstSurfaceOf(
  tx: Executor,
  turnId: string
): Promise<{ type: string; payload: unknown } | undefined> {
  const [surface] = await tx
    .select({ type: turnSurfaces.type, payload: turnSurfaces.payload })
    .from(turnSurfaces)
    .where(and(eq(turnSurfaces.turnId, turnId), eq(turnSurfaces.position, 0)));
  return surface;
}

/** Whether a beat is a morning text or reach-out the reply sweep wrote (`storyTurns.reachOut`). */
export async function isReachOut(tx: Executor, turnId: string): Promise<boolean> {
  const [turn] = await tx
    .select({ reachOut: storyTurns.reachOut })
    .from(storyTurns)
    .where(eq(storyTurns.id, turnId));
  return turn?.reachOut === true;
}

/**
 * The newest beat of the playthrough (set-aside ones not counted), answered
 * or open; null before any. An ending is never open here: the story is over.
 */
export async function latestBeatOf(
  tx: Executor,
  sessionId: string,
  /** A beat to read past: the unopened reach-out a newer one is replacing (reach-out.ts). */
  exceptTurnId: string | null = null
): Promise<LatestBeat | null> {
  const [latest] = await tx
    .select({
      id: storyTurns.id,
      turnOrder: storyTurns.turnOrder,
      selectedChoiceId: storyTurns.selectedChoiceId,
      isEnding: storyTurns.isEnding,
      reachOut: storyTurns.reachOut,
    })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.sessionId, sessionId),
        isNull(storyTurns.setAsideAt),
        ...(exceptTurnId ? [ne(storyTurns.id, exceptTurnId)] : [])
      )
    )
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  if (!latest || (latest.isEnding && !latest.selectedChoiceId)) return null;
  const selected = latest.selectedChoiceId;
  const [[surface], [choice]] = await Promise.all([
    tx
      .select({ type: turnSurfaces.type, payload: turnSurfaces.payload })
      .from(turnSurfaces)
      .where(and(eq(turnSurfaces.turnId, latest.id), eq(turnSurfaces.position, 0))),
    selected
      ? tx
          .select({ reply: turnChoices.reply })
          .from(turnChoices)
          .where(eq(turnChoices.id, selected))
      : Promise.resolve([]),
  ]);
  return {
    id: latest.id,
    turnOrder: latest.turnOrder,
    open: selected === null,
    reachOut: latest.reachOut,
    surface,
    chosenReply: choice?.reply ?? null,
  };
}

/**
 * The beat the reader left open, which the server's texts since were written
 * over: the newest beat set aside after `afterOrder` (the playthrough's
 * latest beat still standing, or null before any) that is no morning text or
 * reach-out. They had it in front of them, so it is still the conversation
 * in hand however many reach-outs have taken each other's place since
 * (reach-out.ts): whoever sent it texts again, and what it said is carried
 * under each one. Null when they left between beats.
 */
export async function leftOpenUnder(
  tx: Executor,
  sessionId: string,
  afterOrder: number | null
): Promise<LatestBeat | null> {
  const [left] = await tx
    .select({ id: storyTurns.id, turnOrder: storyTurns.turnOrder })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.sessionId, sessionId),
        isNotNull(storyTurns.setAsideAt),
        isNull(storyTurns.selectedChoiceId),
        eq(storyTurns.reachOut, false),
        ...(afterOrder === null ? [] : [gt(storyTurns.turnOrder, afterOrder)])
      )
    )
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  if (!left) return null;
  return {
    id: left.id,
    turnOrder: left.turnOrder,
    open: true,
    reachOut: false,
    surface: await firstSurfaceOf(tx, left.id),
    chosenReply: null,
  };
}

export type MorningSender = {
  source: MorningSource;
  conversation: PausedConversation;
  /**
   * `follow_up` only: what they sent that went unanswered, newest first, at
   * most `FOLLOW_UP_REPEATS` of them (the beat it was on is set aside). From
   * a beat the reader had in front of them, only: never an unopened
   * reach-out's own texts.
   */
  unanswered?: string[];
};
