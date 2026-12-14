import { and, eq, inArray, isNotNull, isNull, max, min } from 'drizzle-orm';
import {
  persons,
  personStandings,
  pushDevices,
  storylineSessions,
  storyTurns,
} from '@/db/schema/tables';
import { noDashes } from '@/lib/ai/noDashes';
import { localParts } from '@/lib/utils/local-time';
import { SEEN_EVERY_MS } from '../sessions/sessions.writer';
import * as crossings from '../duets/crossings.service';
import type { Executor } from '../executor';
import { driftedRows } from '../life/drift.service';
import type { StorylineContext } from './generation.types';
import {
  firstTexterOf,
  FOLLOW_UP_REPEATS,
  latestBeatOf,
  leftOpenUnder,
  messagesFrom,
  MORNING_TEXT_DAYS,
  morningSourceOf,
  type CastCandidate,
  type MorningSender,
} from './morning-text';

/**
 * Reach-outs (life-sim stage 2, unit 2; the product owner's calls,
 * 2026-12-08): while a signed-up player is away, someone from their life
 * texts them first, as a beat the server writes, waiting when they return,
 * with a `reply_arrived` notification.
 *
 * A reach-out is the morning text grown up (morning-text.ts), and rides the
 * same path end to end: the same sweep sets it (`sweepMorningTexts`), on the
 * same stamp (`reply_due_kind` `morning`, `morning_text_due_at`), and the
 * reply sweep writes it, free, setting aside a beat left open. So the two can
 * never both be given to a player on one day: there is only one of them.
 *
 * **When** (`reachOutDay`): on days 1, 3 and 7 away, then never again until
 * the player has been back. A day is a local day where the player is, counted
 * from the day they were last here to the day the text would land (when they
 * usually play, `dueFor`). At most one a local day (`morningTextAllowed`),
 * and never more than one waiting: a day 3 or day 7 text takes the place of
 * an earlier one the player hasn't been back to (`mayReplace`: set aside,
 * the new one written where it was), and is never set over one they have,
 * nor over anything else the server wrote (`openBeatFromSweep`). Whether it
 * may is asked when it's set, before it's written, and last under the
 * session's lock when it's saved (`openTurn`), from the stamps as they are
 * then. Texts the reader saw and left open, set aside for the first text of
 * the absence, are carried under every one that follows (`leftOpenUnder`).
 *
 * **Who** (`reachOutSenderFor`), in order:
 *
 * 1. `owed_reply`: the conversation in hand. The person the player last
 *    texted back replies; the person whose texts they left open texts again
 *    (the morning text's `reply` and `follow_up`).
 * 2. `drift`: the main-cast person who has drifted most (`driftedCloseness`).
 * 3. `unfinished`: a main-cast person things were left tense with, once it
 *    has cooled (`UNFINISHED_TENSION`, unseen for `COOL_OFF_DAYS`).
 * 4. `reconnect`: otherwise the main-cast person most involved in the story.
 *
 * Only the main cast reaches out (2 to 4), and only people the player has met
 * in their current story. Someone things are still hot with (high tension,
 * seen in the last `COOL_OFF_DAYS` days) doesn't text first at all. Never
 * someone who blocked the reader in this story (blocks.ts), never the other
 * player's character in a story for two. A new player (their first
 * `MORNING_TEXT_DAYS` days) has no main cast yet, since tiers are judged when
 * a story ends: for them the morning text's first texter stays
 * (`first_text`), so it is still their day-1 reach-out.
 *
 * Its `reason` is recorded on `morning_text_set`, `reply_arrived`,
 * `reply_landed` and `push_sent`: a code from `REACH_OUT_REASONS`, never who.
 */

/** The days away a reach-out lands on, then no more. */
export const REACH_OUT_DAYS = [1, 3, 7] as const;
export type ReachOutDay = (typeof REACH_OUT_DAYS)[number];

/** Why someone reached out: the fixed vocabulary analytics carry. */
export const REACH_OUT_REASONS = [
  'owed_reply',
  'drift',
  'unfinished',
  'reconnect',
  'first_text',
] as const;
export type ReachOutReason = (typeof REACH_OUT_REASONS)[number];

/** Tension from which things were left tense enough to be unfinished business. */
export const UNFINISHED_TENSION = 60;
/** Days unseen before tension has cooled enough for them to text first. */
export const COOL_OFF_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Texts compared as stored and as written: without dashes (noDashes.ts) or outer space. */
const sameText = (text: string) => noDashes(text.trim());

/** Whole local days from one instant's date to another's, where the player is. */
export function localDaysBetween(from: Date, to: Date, timeZone: string): number {
  const a = localParts(from, timeZone);
  const b = localParts(to, timeZone);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS
  );
}

/**
 * Which reach-out a text landing at `dueAt` would be, for a player away
 * since `awaySince`: 1, 3 or 7, or null when none is due. Pure.
 *
 * The day it lands on decides: the latest of days 1, 3 and 7 it has reached.
 * One that couldn't be set on its own day (they left just before midnight, a
 * sweep that didn't run, nobody to send it then) lands late rather than not
 * at all, up to day 7; after that nothing, until they've been back. A text
 * already given in this absence (`lastGivenAt`, after `awaySince`) uses up
 * its day and every earlier one.
 */
export function reachOutDay(input: {
  /** When the player was last here: their last answer, read or own request. */
  awaySince: Date;
  /** When the text would land. */
  dueAt: Date;
  /** When the last one they were given was due, on any story, or null. */
  lastGivenAt: Date | null;
  timeZone: string;
}): ReachOutDay | null {
  const last = REACH_OUT_DAYS[REACH_OUT_DAYS.length - 1];
  // The next time they usually play is day 1, even when that's later today
  // (a night owl's play day ends at 04:00, pauses.ts).
  const day = Math.max(1, localDaysBetween(input.awaySince, input.dueAt, input.timeZone));
  if (day > last) return null;
  const slot = [...REACH_OUT_DAYS].reverse().find((d) => d <= day);
  if (slot === undefined) return null;
  const given =
    input.lastGivenAt && input.lastGivenAt.getTime() > input.awaySince.getTime()
      ? Math.max(1, localDaysBetween(input.awaySince, input.lastGivenAt, input.timeZone))
      : 0;
  return slot > given ? slot : null;
}

/**
 * Whether a reach-out that has come round may take the place of an earlier
 * text still waiting (it is set aside, and the new one written where it
 * was, so there is never more than one). Only a morning text or reach-out
 * the reply sweep wrote (`storyTurns.reachOut`: never a pause's reply, which
 * the reader's own choice is owed, nor any beat they asked for), unanswered,
 * not an ending, and not seen: the reader hasn't answered, asked for a beat,
 * read the story or opened the app since it was written. A read is stamped
 * at most once a minute (`SEEN_EVERY_MS`), so one stamped within a minute
 * before the beat counts as after it. Never in a story for two, where the
 * other player's side may hang on the beat. Pure.
 */
export function mayReplace(
  beat: { reachOut: boolean; answered: boolean; isEnding: boolean; createdAt: Date },
  facts: {
    lastActiveAt: Date;
    lastSeenAt: Date | null;
    /** The latest any of their push devices was seen (the app opened), or null. */
    deviceSeenAt: Date | null;
    storyForTwo: boolean;
  }
): boolean {
  if (!beat.reachOut || beat.answered || beat.isEnding || facts.storyForTwo) return false;
  const written = beat.createdAt.getTime();
  return (
    facts.lastActiveAt.getTime() <= written &&
    (facts.lastSeenAt?.getTime() ?? 0) <= written - SEEN_EVERY_MS &&
    (facts.deviceSeenAt?.getTime() ?? 0) <= written
  );
}

/** Someone in the story who might text first, as the pick reads them. */
export type ReachOutCandidate = CastCandidate & {
  /** Closeness drift has taken since they were last seen (`driftedCloseness`); 0 when none. */
  drift: number;
  /** Whole days since they were last in a beat the player played; 0 when unknown. */
  daysUnseen: number;
  /** Their tension with the player, 0 to 100; null without a standing. */
  tension: number | null;
};

const ROLE_RANK = { protagonist: 0, antagonist: 1, supporting: 2 } as const;

/** By involvement, then role, then id: the same order every time. */
function byInvolvement(a: ReachOutCandidate, b: ReachOutCandidate): number {
  return (
    b.involvement - a.involvement ||
    ROLE_RANK[a.role] - ROLE_RANK[b.role] ||
    (a.characterId < b.characterId ? -1 : a.characterId > b.characterId ? 1 : 0)
  );
}

const tense = (c: ReachOutCandidate) => (c.tension ?? 0) >= UNFINISHED_TENSION;

/** Things are tense with them and haven't had time to cool: they don't text first. Pure. */
export function stillHot(c: ReachOutCandidate): boolean {
  return tense(c) && c.daysUnseen < COOL_OFF_DAYS;
}

/**
 * How long after a new player's first week a text set inside it may still be
 * written from the morning text's first texter: it lands the next day, a
 * little later for a player out of battery.
 */
export const LANDING_GRACE_DAYS = 2;

/**
 * Who reaches out when no reply is owed, and why: the most drifted, then
 * unfinished business that has cooled, then a reconnect. Only the main cast;
 * never someone things are still hot with. Null with nobody. Pure.
 */
export function pickReachOut(
  candidates: readonly ReachOutCandidate[]
): { characterId: string; reason: 'drift' | 'unfinished' | 'reconnect' } | null {
  const able = candidates.filter((c) => c.tier === 'main' && !stillHot(c));
  const [drifted] = able
    .filter((c) => c.drift > 0)
    .sort((a, b) => b.drift - a.drift || b.daysUnseen - a.daysUnseen || byInvolvement(a, b));
  if (drifted) return { characterId: drifted.characterId, reason: 'drift' };
  const [unfinished] = able
    .filter(tense)
    .sort(
      (a, b) =>
        (b.tension ?? 0) - (a.tension ?? 0) || b.daysUnseen - a.daysUnseen || byInvolvement(a, b)
    );
  if (unfinished) return { characterId: unfinished.characterId, reason: 'unfinished' };
  const [reconnect] = [...able].sort(byInvolvement);
  return reconnect ? { characterId: reconnect.characterId, reason: 'reconnect' } : null;
}

/** The reason as the beat's writer is told it: only where it changes what's written. */
export function writtenReason(
  reason: ReachOutReason | undefined
): 'drift' | 'unfinished' | 'reconnect' | undefined {
  return reason === 'drift' || reason === 'unfinished' || reason === 'reconnect'
    ? reason
    : undefined;
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * `mayReplace` for a beat of this playthrough, read now: the beat, when any
 * of the player's devices last opened the app, and whether the story is one
 * for two. False for a beat that isn't there.
 */
export async function mayReplaceBeat(
  tx: Executor,
  session: { userId: string; lastActiveAt: Date; lastSeenAt: Date | null },
  turnId: string
): Promise<boolean> {
  const [beat] = await tx
    .select({
      reachOut: storyTurns.reachOut,
      selectedChoiceId: storyTurns.selectedChoiceId,
      setAsideAt: storyTurns.setAsideAt,
      isEnding: storyTurns.isEnding,
      createdAt: storyTurns.createdAt,
      storylineId: storylineSessions.storylineId,
    })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(and(eq(storyTurns.id, turnId), eq(storylineSessions.userId, session.userId)));
  if (!beat || beat.setAsideAt) return false;
  const [device] = await tx
    .select({ at: max(pushDevices.lastSeenAt) })
    .from(pushDevices)
    .where(eq(pushDevices.userId, session.userId));
  const duet = await crossings.duetSideOf(tx, beat.storylineId);
  return mayReplace(
    {
      reachOut: beat.reachOut,
      answered: beat.selectedChoiceId !== null,
      isEnding: beat.isEnding,
      createdAt: beat.createdAt,
    },
    {
      lastActiveAt: session.lastActiveAt,
      lastSeenAt: session.lastSeenAt,
      deviceSeenAt: device?.at ? new Date(device.at) : null,
      storyForTwo: duet !== null,
    }
  );
}

export type ReachOutSender = MorningSender & {
  reason: ReachOutReason;
  /**
   * It takes the place of an earlier reach-out the reader never opened
   * (`mayReplace`): what that one said, so this one says something else, and
   * whether the same person sent it, who is then trying again. Only its own
   * texts: what it carried from a beat the reader saw is `unanswered` again,
   * never called unopened.
   */
  replaces?: { samePerson: boolean; texts: string[] };
};

/**
 * Who the server-written text is from, in this story as the player has met
 * it (`visible`, `contextAsOf`), and why. Null with nobody to send it. The
 * one place this is decided: the sweep that sets it, the reply sweep
 * announcing it and the beat that writes it all ask here, and read the same
 * latest beat (an open beat being set aside is still the latest until the
 * text is saved).
 */
export async function reachOutSenderFor(
  tx: Executor,
  userId: string,
  sessionId: string,
  visible: Pick<StorylineContext, 'characters' | 'timeline'>,
  storylineId: string,
  now: Date = new Date(),
  /**
   * True from the sweep deciding whether to set one; false where one already
   * set is announced or written, a day or so later, which a new player's
   * first week must not have run out on meanwhile.
   */
  setting = false
): Promise<ReachOutSender | null> {
  // A story for two: the other real player's character is only ever written
  // by the crossings rules (crossings.service.ts), never as a reach-out.
  const partnerId = (await crossings.duetSideOf(tx, storylineId))?.partnerCharacterId ?? null;
  // Someone who blocked the reader in this story sends nothing more (blocks.ts).
  const blocked = new Set(
    (
      await tx
        .select({ id: storyTurns.blockedByCharacterId })
        .from(storyTurns)
        .where(
          and(
            eq(storyTurns.sessionId, sessionId),
            isNull(storyTurns.setAsideAt),
            isNotNull(storyTurns.blockedByCharacterId)
          )
        )
    ).map((row) => row.id)
  );
  const met = visible.characters.filter(
    (c) => !c.isSelf && c.id !== partnerId && !blocked.has(c.id)
  );

  // 1. The conversation in hand: a reply owed, or texts they left unanswered.
  // An earlier reach-out still open is the text this one replaces, not a
  // conversation left open: who sends this one is chosen afresh, from the
  // story as the reader left it (the callers decide whether it may be
  // replaced, `mayReplace`; a text is only ever set over one that may). As
  // they left it: a beat they had open when the first text of this absence
  // was written over it (`leftOpenUnder`) is still the conversation in hand,
  // and what it said is carried under every text that takes another's place,
  // since the beat itself is in no history and no thread.
  const top = await latestBeatOf(tx, sessionId);
  const earlier = top?.open && top.reachOut ? top : null;
  const standing = earlier ? await latestBeatOf(tx, sessionId, earlier.id) : top;
  const latest = earlier
    ? ((await leftOpenUnder(tx, sessionId, standing?.turnOrder ?? null)) ?? standing)
    : top;
  const picked = morningSourceOf(latest);
  const inHand =
    picked.conversation && met.some((c) => c.id === picked.conversation.characterId)
      ? picked
      : null;
  // What they left unanswered, from the beat they saw: repeated under this one.
  const unanswered =
    inHand?.source === 'follow_up'
      ? messagesFrom(latest?.surface, inHand.conversation.characterId).slice(0, FOLLOW_UP_REPEATS)
      : [];
  const earlierFrom = earlier ? morningSourceOf(earlier).conversation?.characterId : undefined;
  // What the replaced text itself said: without anything it was carrying from
  // a beat the reader saw, which was opened, and is carried again.
  const seen = new Set(unanswered.map(sameText));
  const replacing = (characterId: string) =>
    earlier
      ? {
          replaces: {
            samePerson: characterId === earlierFrom,
            texts: earlierFrom
              ? messagesFrom(earlier.surface, earlierFrom)
                  .filter((text) => !(characterId === earlierFrom && seen.has(sameText(text))))
                  .slice(0, FOLLOW_UP_REPEATS)
              : [],
          },
        }
      : {};
  if (inHand) {
    return inHand.source === 'follow_up'
      ? {
          source: inHand.source,
          reason: 'owed_reply',
          conversation: inHand.conversation,
          unanswered,
          ...replacing(inHand.conversation.characterId),
        }
      : {
          source: inHand.source,
          reason: 'owed_reply',
          conversation: inHand.conversation,
          ...replacing(inHand.conversation.characterId),
        };
  }
  if (!met.length) return null;

  // One after another: inside a transaction these share a client.
  const personIds = met.map((c) => c.personId);
  const tiers = new Map(
    (
      await tx
        .select({ id: persons.id, tier: persons.castTier })
        .from(persons)
        .where(and(eq(persons.userId, userId), inArray(persons.id, personIds)))
    ).map((row) => [row.id, row.tier] as const)
  );
  const standings = await tx
    .select({
      personId: personStandings.personId,
      closeness: personStandings.closeness,
      chosenCloseness: personStandings.chosenCloseness,
      lastSeenAt: personStandings.lastSeenAt,
      tension: personStandings.tension,
    })
    .from(personStandings)
    .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, personIds)));
  const drifted = await driftedRows(userId, standings, now, tx);
  const tensions = new Map(standings.map((row) => [row.personId, row.tension] as const));
  const candidates = met.map((c) => ({
    characterId: c.id,
    tier: tiers.get(c.personId) ?? null,
    involvement: visible.timeline.filter((beat) => beat.participantCharacterIds.includes(c.id))
      .length,
    role: c.role,
    drift: drifted.get(c.personId)?.drift ?? 0,
    daysUnseen: drifted.get(c.personId)?.daysUnseen ?? 0,
    tension: tensions.get(c.personId) ?? null,
  }));

  // 2 to 4. Someone from their main cast: drifted, unfinished, or a reconnect.
  const reaching = pickReachOut(candidates);
  if (reaching) {
    return {
      source: 'first_text',
      reason: reaching.reason,
      conversation: { channel: 'texts', characterId: reaching.characterId },
      ...replacing(reaching.characterId),
    };
  }

  // A new player has no main cast yet: the morning text's first texter.
  const [first] = await tx
    .select({ at: min(storyTurns.createdAt) })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(eq(storylineSessions.userId, userId));
  const firstAt = first?.at ? new Date(first.at) : null;
  const newFor = (MORNING_TEXT_DAYS + (setting ? 0 : LANDING_GRACE_DAYS)) * DAY_MS;
  if (!firstAt || now.getTime() - firstAt.getTime() >= newFor) return null;
  // Never someone things are still hot with, here either.
  const characterId = firstTexterOf(candidates.filter((c) => !stillHot(c)));
  return characterId
    ? {
        source: 'first_text',
        reason: 'first_text',
        conversation: { channel: 'texts', characterId },
        ...replacing(characterId),
      }
    : null;
}
