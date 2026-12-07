import { ENERGY_WINDOW_MS, TURN_ENERGY_PER_DAY } from '../sessions/energy.service';
import { createHash } from 'node:crypto';
import type { PushKind, PushMessage } from './push.types';

/**
 * Who gets a notification, and when. Pure, so every rule is testable.
 *
 * Two kinds, and the rules are the ones the iPhone's battery reminder kept:
 *
 * - **battery_back:** the player ran out, the first point has returned, and they
 *   haven't played since. Once. Never for an admin, who can't run out.
 * - **story_waiting:** a story in progress and a day away, then three days away.
 *   Two at most, and never while they're charging, when they couldn't play.
 *
 * Everyone: between 09:00 and 22:00 where they are, at least 20 hours apart, and
 * nothing after a week away, so nobody hears from a story they've left. A new
 * turn starts it all again, which is also why a player can't be sent more than
 * three in a row.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const QUIET_UNTIL = 9;
const QUIET_FROM = 22;
const MINIMUM_GAP_MS = 20 * HOUR;
const GIVE_UP_AFTER_MS = 7 * DAY;
/** Away this long before the first "story waiting", and the second. */
const WAITING_AFTER_MS = [DAY, 3 * DAY];

export const MESSAGES: Record<PushKind, PushMessage> = {
  battery_back: { title: 'your phone has charged.', body: 'your story’s waiting.' },
  story_waiting: { title: 'your story’s waiting.', body: 'pick up where you left off.' },
  story_ready: { title: 'your story’s ready.', body: 'made from your life. it’s on your desk.' },
  // The reply sweep counts the texts it brings (`storyWaitingMessage`); this is
  // only the wording without a count.
  reply_arrived: {
    title: 'your story’s waiting on your choice.',
    body: 'pick up where you left off.',
  },
  // A story for two: the other player did something this side will hear about
  // (crossings.service.ts). Never who, or what.
  duet_moved: {
    title: 'your story for two just moved.',
    body: 'something happened. see what’s waiting.',
  },
  // To the inviter, when their friend accepts (invites.service.ts). Never who.
  invite_accepted: {
    title: 'your friend said yes.',
    body: 'your story for two is next.',
  },
};

/**
 * "your story's ready." for a player mid-episode in a pool season or their
 * first story: their own story starts at the next episode break (the season
 * swap), not on the desk now. Never a name.
 */
export function storyReadyMessage({ midSeason }: { midSeason: boolean }): PushMessage {
  return midSeason
    ? { title: 'your story’s ready.', body: 'it starts after this episode.' }
    : MESSAGES.story_ready;
}

/** Away this long before "your story for two just moved". */
const CROSSING_AWAY_MS = 30 * 60 * 1000;

/**
 * The "story waiting" wording, tested 50/50 (the user's call, 2026-11-25).
 * `today` is the message above. `texts` counts the waiting beat's texts,
 * never naming who sent them or quoting them, or with no texts waiting, says
 * the story is waiting on a choice. A player keeps one arm, so opens can be
 * compared person by person (`push_sent`'s `copy`, docs/metrics.md).
 */
export type StoryWaitingArm = 'today' | 'texts';
export type StoryWaitingCopy = 'today' | 'texts' | 'choice' | 'episode';

/**
 * "Story waiting" for a player at the break between two episodes (the latest
 * beat answered and ending its episode): the next episode is what's waiting,
 * whichever arm they're in. Still `story_waiting`, with the same rules and
 * timing, so every app opens the desk on it, where the break is shown.
 */
export const EPISODE_WAITING: PushMessage = {
  title: 'your next episode’s waiting.',
  body: 'pick up where you left off.',
};

export function storyWaitingArm(userId: string): StoryWaitingArm {
  return createHash('sha256').update(`push-copy:${userId}`).digest()[0] % 2 === 0
    ? 'today'
    : 'texts';
}

/**
 * `texts`: how many texts the beat waiting for an answer has; 0 for none, or
 * none waiting. `atEpisodeBreak`: the player is between two episodes.
 */
export function storyWaitingMessage(
  arm: StoryWaitingArm,
  texts: number,
  { atEpisodeBreak = false }: { atEpisodeBreak?: boolean } = {}
): { message: PushMessage; copy: StoryWaitingCopy } {
  if (atEpisodeBreak) return { message: EPISODE_WAITING, copy: 'episode' };
  if (arm === 'today') return { message: MESSAGES.story_waiting, copy: 'today' };
  if (texts > 0) {
    return {
      message: {
        title: texts === 1 ? '1 new text in your story.' : `${texts} new texts in your story.`,
        body: 'they’re waiting on your answer.',
      },
      copy: 'texts',
    };
  }
  return {
    message: { title: 'your story’s waiting on your choice.', body: 'pick up where you left off.' },
    copy: 'choice',
  };
}

export type PushFacts = {
  /** The player's latest turn. */
  lastTurnAt: Date;
  /** Turns in the 24 hours up to and including it, and the oldest of them. */
  turnsInWindow: number;
  oldestInWindow: Date;
  /** The last time the app opened, which also says they're around. */
  lastSeenAt: Date;
  timeZone: string;
  /** Sent since the latest turn. */
  sends: { kind: PushKind; sentAt: Date }[];
  /** The last one sent, whenever that was. */
  lastSentAt: Date | null;
  /** An admin, whose battery never runs out, so it never comes back either. */
  unlimitedEnergy: boolean;
  /**
   * Someone in a story of theirs replies later (pauses.ts): the reply's own
   * notification is coming, so no "story waiting" meanwhile.
   */
  replyOwed?: boolean;
  /**
   * In a story for two, the other player did something this player's side
   * will open with, since they were last here (crossings.service.ts).
   */
  crossingWaiting?: boolean;
};

export type PushDecision = { kind: PushKind; ordinal: number };

function hourIn(timeZone: string, now: Date): number {
  const hour = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(now);
  return Number(hour);
}

export function decidePush(facts: PushFacts, now: Date): PushDecision | null {
  const at = now.getTime();
  const away = Math.max(facts.lastTurnAt.getTime(), facts.lastSeenAt.getTime());

  if (at - facts.lastTurnAt.getTime() > GIVE_UP_AFTER_MS) return null;
  if (facts.lastSentAt && at - facts.lastSentAt.getTime() < MINIMUM_GAP_MS) return null;

  const hour = hourIn(facts.timeZone, now);
  if (hour < QUIET_UNTIL || hour >= QUIET_FROM) return null;

  if (!facts.unlimitedEnergy && facts.turnsInWindow >= TURN_ENERGY_PER_DAY) {
    const back = facts.oldestInWindow.getTime() + ENERGY_WINDOW_MS;
    if (at < back) return null;
    if (!facts.sends.some((send) => send.kind === 'battery_back')) {
      return { kind: 'battery_back', ordinal: 0 };
    }
  }

  if (
    facts.crossingWaiting &&
    at - away >= CROSSING_AWAY_MS &&
    !facts.sends.some((send) => send.kind === 'duet_moved')
  ) {
    return { kind: 'duet_moved', ordinal: 0 };
  }

  if (facts.replyOwed) return null;
  const ordinal = facts.sends.filter((send) => send.kind === 'story_waiting').length;
  const wait = WAITING_AFTER_MS[ordinal];
  if (wait === undefined || at - away < wait) return null;
  return { kind: 'story_waiting', ordinal };
}
