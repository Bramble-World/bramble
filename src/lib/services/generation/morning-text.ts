import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { persons, storyTurns, turnChoices, turnSurfaces } from '@/db/schema/tables';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import { IMESSAGE_TYPE } from '@/lib/surfaces/imessage.surface';
import type { PushMessage } from '../push/push.types';
import * as crossings from '../duets/crossings.service';
import type { Executor } from '../executor';
import type { StorylineContext } from './generation.types';
import { localDate, pausedConversationOf, type PausedConversation } from './pauses';

/**
 * The morning text (the user's calls, 2026-12-08): a new player who leaves
 * between beats hears from the story the next day. New players came back the
 * next day at about 8%, and once they left nothing in the story happened
 * while they were away; a reply that comes later, with its `reply_arrived`
 * notification, was opened about 26% of the time against about 4% for "story
 * waiting". Pauses (pauses.ts) are never on a first day, in a first story or
 * before 6 beats in a day, so new players never got one.
 *
 * Set when the player leaves (`sweepMorningTexts`, run with the reply sweep):
 * a signed-up player in their first `MORNING_TEXT_DAYS` days (from their
 * earliest beat on any story, as pauses count it), away from their current
 * story for `MORNING_TEXT_AWAY_MS` with its latest beat answered (an episode
 * break included) and no reply already owed, at most once a local day. The
 * session's `reply_due_at` is set for tomorrow at their usual hour, with
 * `reply_due_kind` `morning` (`MORNING_KIND`), and `morning_text_due_at`
 * records when it lands, for the once-a-day rule. A player out of battery
 * gets it no sooner than their next point back (`morningDueAt`).
 *
 * Who texts (`morningSourceOf`, `firstTexterOf`): when the beat they last
 * answered was someone's texts or DMs and the choice they picked texted back
 * (it had a `reply`), that person replies, in the same app (`reply`).
 * Otherwise (an action, or an episode break) the next beat opens with a text
 * from the most involved of their main cast in this story (`first_text`).
 *
 * Delivered by the reply sweep like any due reply, but free: it spends no
 * battery. It still waits while the player has none, since the app shows a
 * charging desk with nothing to open then. Its notification never names
 * anyone (`morningTextMessage`), and says "a reply" or "a new text" only
 * when the beat written really is that (`carriesMorningText`). A player who asks for a beat before it's due
 * came back on their own: it's dropped (`morningOnRequest`), and a real
 * pause's ways (`waitingOn`, the story going on around the wait, the 409)
 * never apply to it.
 */

export const MORNING_KIND = 'morning' as const;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Away from the story this long, between beats, before a morning text is set. */
export const MORNING_TEXT_AWAY_MS = 45 * MINUTE_MS;
/** Only in a player's first week, from their earliest beat on any story. */
export const MORNING_TEXT_DAYS = 7;

export type MorningSource = 'reply' | 'first_text';

export type MorningFacts = {
  isGuest: boolean;
  /** The current story is still going: not ended, shelved or dropped. */
  storyOpen: boolean;
  /** A reply is already owed in it (a real pause, or a morning text already set). */
  replyOwed: boolean;
  /** Its latest beat exists and is answered (awaiting the next beat), a break included. */
  latestAnswered: boolean;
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
  timeZone: string;
  now: Date;
};

/** Whether this player gets a morning text set now. Pure, so every rule is testable. */
export function morningTextAllowed(facts: MorningFacts): boolean {
  if (facts.isGuest || !facts.storyOpen || facts.replyOwed || !facts.latestAnswered) return false;
  if (facts.sinceFirstBeatMs === null || facts.sinceFirstBeatMs >= MORNING_TEXT_DAYS * DAY_MS) {
    return false;
  }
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

/** The beat the player last answered: its first surface, and the reply the picked choice sent. */
export type AnsweredBeat = {
  surface: { type: string; payload: unknown } | undefined;
  /** The chosen choice's `reply` (what the player texted back), or null for an action. */
  chosenReply: string | null;
};

/**
 * `reply` when the player texted someone back (the beat was texts or DMs and
 * the choice they picked had a `reply`): that person, in that app. Otherwise
 * `first_text`.
 */
export function morningSourceOf(
  beat: AnsweredBeat | null
):
  | { source: 'reply'; conversation: PausedConversation }
  | { source: 'first_text'; conversation: null } {
  const conversation =
    beat?.chosenReply?.trim() &&
    (beat.surface?.type === IMESSAGE_TYPE || beat.surface?.type === DM_TYPE)
      ? pausedConversationOf(beat.surface)
      : null;
  return conversation
    ? { source: 'reply', conversation }
    : { source: 'first_text', conversation: null };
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
 * stays in the story.
 */
export function morningTextMessage(source: MorningSource): PushMessage {
  return source === 'reply'
    ? { title: 'you’ve got a reply in your story.', body: 'they’re waiting on your answer.' }
    : { title: 'you’ve got a new text in your story.', body: 'they’re waiting on your answer.' };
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

/** The newest beat of the playthrough (set-aside ones not counted), if it's answered. */
export async function answeredBeatOf(
  tx: Executor,
  sessionId: string
): Promise<AnsweredBeat | null> {
  const [latest] = await tx
    .select({ id: storyTurns.id, selectedChoiceId: storyTurns.selectedChoiceId })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, sessionId), isNull(storyTurns.setAsideAt)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  if (!latest?.selectedChoiceId) return null;
  const [[surface], [choice]] = await Promise.all([
    tx
      .select({ type: turnSurfaces.type, payload: turnSurfaces.payload })
      .from(turnSurfaces)
      .where(and(eq(turnSurfaces.turnId, latest.id), eq(turnSurfaces.position, 0))),
    tx
      .select({ reply: turnChoices.reply })
      .from(turnChoices)
      .where(eq(turnChoices.id, latest.selectedChoiceId)),
  ]);
  return { surface, chosenReply: choice?.reply ?? null };
}

export type MorningSender = {
  source: MorningSource;
  conversation: PausedConversation;
};

/**
 * Who the morning text is from, in this story as the player has met it
 * (`visible`, `contextAsOf`): the person they texted back, or the first
 * texter. Null with nobody met to send it. Never a story-for-two partner.
 */
export async function morningSenderFor(
  tx: Executor,
  sessionId: string,
  visible: Pick<StorylineContext, 'characters' | 'timeline'>,
  storylineId: string
): Promise<MorningSender | null> {
  // A story for two: the other real player's character is only ever written
  // by the crossings rules (crossings.service.ts), never as a morning text.
  const partnerId = (await crossings.duetSideOf(tx, storylineId))?.partnerCharacterId ?? null;
  const met = visible.characters.filter((c) => !c.isSelf && c.id !== partnerId);
  const picked = morningSourceOf(await answeredBeatOf(tx, sessionId));
  if (picked.source === 'reply' && met.some((c) => c.id === picked.conversation.characterId)) {
    return { source: 'reply', conversation: picked.conversation };
  }
  if (!met.length) return null;
  const tiers = new Map(
    (
      await tx
        .select({ id: persons.id, tier: persons.castTier })
        .from(persons)
        .where(
          inArray(
            persons.id,
            met.map((c) => c.personId)
          )
        )
    ).map((row) => [row.id, row.tier] as const)
  );
  const characterId = firstTexterOf(
    met.map((c) => ({
      characterId: c.id,
      tier: tiers.get(c.personId) ?? null,
      involvement: visible.timeline.filter((beat) => beat.participantCharacterIds.includes(c.id))
        .length,
      role: c.role,
    }))
  );
  return characterId
    ? { source: 'first_text', conversation: { channel: 'texts', characterId } }
    : null;
}
