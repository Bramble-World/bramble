import { atLocal, localParts } from '@/lib/utils/local-time';
import { ENERGY_LIMIT } from '../sessions/energy.service';
import type { PushKind, PushMessage } from './push.types';

/**
 * Who gets a notification, and when. Pure, so every rule is testable.
 *
 * The sweep's kinds, and the rules are the ones the iPhone's battery reminder kept:
 *
 * - **battery_back:** the player ran out (their last turn left the battery
 *   below a whole point), it's at least half full again
 *   (`BATTERY_BACK_POINTS`), and they haven't played since. Once. Never for an
 *   admin, who can't run out.
 * - **story_waiting:** a story in progress and a day away, then three days away.
 *   Two at most, and never while they're charging, when they couldn't play.
 * - **duet_moved:** in a story for two, the other player did something.
 *
 * When (2026-12-08, the user's call): at the player's play window, the three
 * hours of the day they usually play (`playWindowOf`), as `reply_arrived`
 * is (`nextGoodMoment`); `duet_moved` answers what a friend just did, so it
 * goes whenever it's due, outside the floor. Never 00:00–08:00 where they are
 * (`FLOOR_UNTIL`), for anyone. A player whose window isn't known yet (fewer
 * than `WINDOW_MIN_BEATS` answers in two weeks, or it couldn't be read) gets
 * the hours everyone had before: 09:00–22:00.
 *
 * Everyone: at least 20 hours apart, and nothing after a week away, so nobody
 * hears from a story they've left. A new turn starts it all again, which is
 * also why a player can't be sent more than three in a row.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Before the play window, and still the hours without one: 09:00–22:00. */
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
  // The reply sweep counts the texts it brings (`newTextsMessage`); this is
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
  // A life (the life game), in place of "story waiting". Never a name.
  life_waiting: { title: 'your life is waiting.', body: 'pick up where you left off.' },
};

/** "Battery back" for a player in a life: the same title, and their life in place of a story. */
export const LIFE_BATTERY_BACK: PushMessage = {
  title: 'your phone has charged.',
  body: 'your life is waiting.',
};

/**
 * What the sweep's decision becomes for a player whose latest beat is a
 * life's: the battery, or "your life is waiting" where a story's player gets
 * "story waiting" (same rules, same timing, its own kind). Anything else a
 * story would send is never sent for a life: null.
 */
export function lifePush(
  kind: PushKind
): { kind: 'battery_back' | 'life_waiting'; message: PushMessage } | null {
  if (kind === 'battery_back') return { kind, message: LIFE_BATTERY_BACK };
  if (kind === 'story_waiting') return { kind: 'life_waiting', message: MESSAGES.life_waiting };
  return null;
}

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
 * Which "story waiting" wording went, on `push_sent`'s `copy`. The 50/50
 * wording test (2026-11-25 to 2026-12-08: `today` against a count of the
 * waiting beat's texts) is over: `today` won (4.7% of sends opened and played
 * within an hour, against 3.2%), so everyone gets it, or `episode` at a break.
 */
export type StoryWaitingCopy = 'today' | 'episode';

/**
 * "Story waiting" for a player at the break between two episodes (the latest
 * beat answered and ending its episode): the next episode is what's waiting.
 * Still `story_waiting`, with the same rules and timing, so every app opens
 * the desk on it, where the break is shown.
 */
export const EPISODE_WAITING: PushMessage = {
  title: 'your next episode’s waiting.',
  body: 'pick up where you left off.',
};

/** `atEpisodeBreak`: the player is between two episodes. */
export function storyWaitingMessage({
  atEpisodeBreak = false,
}: { atEpisodeBreak?: boolean } = {}): { message: PushMessage; copy: StoryWaitingCopy } {
  if (atEpisodeBreak) return { message: EPISODE_WAITING, copy: 'episode' };
  return { message: MESSAGES.story_waiting, copy: 'today' };
}

/**
 * A reply's notification (pauses.ts): how many texts it brings ("2 new texts
 * in your story."), never who sent them or what they say, or with none, that
 * the story is waiting on a choice.
 */
export function newTextsMessage(texts: number): PushMessage {
  if (texts > 0) {
    return {
      title: texts === 1 ? '1 new text in your story.' : `${texts} new texts in your story.`,
      body: 'they’re waiting on your answer.',
    };
  }
  return MESSAGES.reply_arrived;
}

/**
 * How full the battery is again before "your phone has charged." goes: half.
 *
 * With a point back every hour, the first one is back within the hour of
 * running out, and 5% isn't "charged": a player who opened the app for it
 * would play one beat and be empty again. Half is ten beats, about ten hours
 * after running out, which a play window the next day usually passes anyway.
 */
export const BATTERY_BACK_POINTS = ENERGY_LIMIT / 2;

export type PushFacts = {
  /** The player's latest turn. */
  lastTurnAt: Date;
  /**
   * The battery was below a whole point just after the latest turn: they ran
   * out (`pointsBackAt`).
   */
  ranOut: boolean;
  /**
   * When it's back to `BATTERY_BACK_POINTS` after the latest turn; null unless
   * `ranOut`.
   */
  backAt: Date | null;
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
   * Someone in a story of theirs replies later (pauses.ts), or a reply's
   * notification is held for their window (reply.sweep.ts): the reply's own
   * notification is coming, so no "story waiting" meanwhile.
   */
  replyOwed?: boolean;
  /** When they usually play (`playWindowOf`), or null while it isn't known. */
  window?: PlayWindow | null;
  /**
   * In a story for two, the other player did something this player's side
   * will open with, since they were last here (crossings.service.ts).
   */
  crossingWaiting?: boolean;
};

export type PushDecision = { kind: PushKind; ordinal: number };

// ── The play window ──────────────────────────────────────────────────────────

/**
 * The three hours of the day a player usually plays, starting at `start`
 * (a local hour, 0–23; it may run past midnight). Pushes sent within 2 hours
 * of it were opened 22.9% of the time, against 15.5% when 6 or more hours
 * off (PostHog, 30 days to 2026-12-08).
 */
export type PlayWindow = { start: number };

/** How long a play window is. */
export const WINDOW_HOURS = 3;
/** Answers in `WINDOW_DAYS` before a window is known; fewer, and it isn't. */
export const WINDOW_MIN_BEATS = 10;
/** How far back a window is read. */
export const WINDOW_DAYS = 14;
/** Nothing is sent from midnight until this local hour, to anyone. */
export const FLOOR_UNTIL = 8;

/**
 * The play window from how many answers fell in each local hour (24 counts,
 * hour 0 first): the three hours in a row, wrapping past midnight, with the
 * most. Null with fewer than `WINDOW_MIN_BEATS` in all. A tie goes to the
 * window starting earliest from 08:00 on, so one outside the floor wins over
 * one inside it.
 */
export function playWindowOf(byHour: ReadonlyArray<number>): PlayWindow | null {
  const count = (hour: number) => byHour[((hour % 24) + 24) % 24] ?? 0;
  let total = 0;
  for (let hour = 0; hour < 24; hour += 1) total += count(hour);
  if (total < WINDOW_MIN_BEATS) return null;

  let best: PlayWindow | null = null;
  let most = -1;
  for (let i = 0; i < 24; i += 1) {
    const start = (FLOOR_UNTIL + i) % 24;
    let sum = 0;
    for (let k = 0; k < WINDOW_HOURS; k += 1) sum += count(start + k);
    if (sum > most) {
      most = sum;
      best = { start };
    }
  }
  return best;
}

/** Counts per local hour from a list of local hours: `playWindowOf`'s input. */
export function hourCounts(hours: ReadonlyArray<number>): number[] {
  const counts = new Array<number>(24).fill(0);
  for (const hour of hours) counts[((hour % 24) + 24) % 24] += 1;
  return counts;
}

const MINUTES_IN_DAY = 24 * 60;

/**
 * The longest a sweep that sends notifications waits between runs (the push
 * sweep, every 10 minutes; the reply sweep every 5), in minutes.
 */
export const SWEEP_EVERY_MINUTES = 10;

/**
 * The latest a notification is ever aimed at, in minutes after local
 * midnight: a sweep interval before the floor, so the run that finds it due
 * still comes before 00:00.
 */
export const LATEST_MOMENT = MINUTES_IN_DAY - SWEEP_EVERY_MINUTES;

/**
 * Where a window really opens, in minutes after local midnight. One starting
 * in the floor moves to its nearest edge: 00:00–03:59 to 23:00 the evening
 * before (an hour before the floor, so a moment in it is always caught by a
 * sweep), 04:00–07:59 to 08:00.
 */
export function windowOpensAt(window: PlayWindow): number {
  if (window.start < 4) return 23 * 60;
  if (window.start < FLOOR_UNTIL) return FLOOR_UNTIL * 60;
  return window.start * 60;
}

/** Whether it's between 00:00 and 08:00 where the player is. */
export function inFloor(now: Date, timeZone: string): boolean {
  return localParts(now, timeZone).hour < FLOOR_UNTIL;
}

/** The hours before the play window, and without one: 22:00–09:00. */
function inQuietHours(now: Date, timeZone: string): boolean {
  const { hour } = localParts(now, timeZone);
  return hour < QUIET_UNTIL || hour >= QUIET_FROM;
}

/**
 * Whether now is a good moment to tell this player something: inside their
 * window (from where it opens, `windowOpensAt`, for `WINDOW_HOURS`) and not
 * in the floor; without a window, 09:00–22:00.
 */
export function inGoodMoment(now: Date, timeZone: string, window: PlayWindow | null): boolean {
  if (!window) return !inQuietHours(now, timeZone);
  const { hour, minute } = localParts(now, timeZone);
  if (hour < FLOOR_UNTIL) return false;
  const since = (hour * 60 + minute - windowOpensAt(window) + MINUTES_IN_DAY) % MINUTES_IN_DAY;
  return since < WINDOW_HOURS * 60;
}

/**
 * The next good moment to tell this player something, from `now`: now, when
 * it's one (`inGoodMoment`); otherwise the next time their window opens, 20
 * to 30 minutes in, so they're likely back by then (never past
 * `LATEST_MOMENT`, 23:50, so a sweep still finds it before the floor).
 * Without a window, as before: the
 * next 09:00–09:30. One function for every notification that waits.
 */
export function nextGoodMoment(
  now: Date,
  timeZone: string,
  window: PlayWindow | null,
  random: () => number = Math.random
): Date {
  if (inGoodMoment(now, timeZone, window)) return now;
  const today = localParts(now, timeZone);
  const minute = window
    ? Math.min(LATEST_MOMENT, windowOpensAt(window) + 20 + Math.floor(random() * 10))
    : QUIET_UNTIL * 60 + Math.floor(random() * 30);
  for (let ahead = 0; ahead <= 2; ahead += 1) {
    const at = atLocal(timeZone, today.year, today.month, today.day + ahead, 0, minute);
    if (at.getTime() > now.getTime()) return at;
  }
  // Unreachable: a day ahead is always later. Kept so a type can't lie.
  return new Date(now.getTime() + DAY);
}

/**
 * The hours between now and where the window opens (`windowOpensAt`, after
 * the floor's mapping: 23:00 for a window starting 00:00–03:59, 08:00 for
 * 04:00–07:59) where the player is, the short way round the clock (0–12):
 * `push_sent`'s `hours_from_window`.
 */
export function hoursFromWindow(now: Date, timeZone: string, window: PlayWindow): number {
  const opens = Math.floor(windowOpensAt(window) / 60);
  const apart = Math.abs(localParts(now, timeZone).hour - opens) % 24;
  return Math.min(apart, 24 - apart);
}

/** `push_sent`'s timing properties: whether a window was known, and how far off it this went. */
export function windowProperties(
  now: Date,
  timeZone: string,
  window: PlayWindow | null
): { window_known: boolean; hours_from_window: number | null } {
  return window
    ? { window_known: true, hours_from_window: hoursFromWindow(now, timeZone, window) }
    : { window_known: false, hours_from_window: null };
}

/**
 * Whether a notification that answers something just done (a friend's move
 * in a story for two, a friend accepting an invite) may go now: outside the
 * floor with a window, and in 09:00–22:00 without one, as before.
 */
export function promptMomentOk(now: Date, timeZone: string, window: PlayWindow | null): boolean {
  return window ? !inFloor(now, timeZone) : !inQuietHours(now, timeZone);
}

/**
 * The rules that need nothing but the latest turn and the last send: a week
 * gone, or another sent in the last 20 hours. The sweep checks them before
 * reading anything else (the play window).
 */
export function ruledOutEarly(
  facts: Pick<PushFacts, 'lastTurnAt' | 'lastSentAt'>,
  now: Date
): boolean {
  const at = now.getTime();
  if (at - facts.lastTurnAt.getTime() > GIVE_UP_AFTER_MS) return true;
  return facts.lastSentAt !== null && at - facts.lastSentAt.getTime() < MINIMUM_GAP_MS;
}

export function decidePush(facts: PushFacts, now: Date): PushDecision | null {
  const at = now.getTime();
  const away = Math.max(facts.lastTurnAt.getTime(), facts.lastSeenAt.getTime());
  const window = facts.window ?? null;

  if (ruledOutEarly(facts, now)) return null;

  const goodMoment = inGoodMoment(now, facts.timeZone, window);
  const prompt = promptMomentOk(now, facts.timeZone, window);
  if (!goodMoment && !prompt) return null;

  if (!facts.unlimitedEnergy && facts.ranOut && facts.backAt) {
    if (at < facts.backAt.getTime()) return null;
    // At their window. Outside it, a due `duet_moved` may still go (below);
    // "story waiting" waits for the window anyway.
    if (goodMoment && !facts.sends.some((send) => send.kind === 'battery_back')) {
      return { kind: 'battery_back', ordinal: 0 };
    }
  }

  if (
    prompt &&
    facts.crossingWaiting &&
    at - away >= CROSSING_AWAY_MS &&
    !facts.sends.some((send) => send.kind === 'duet_moved')
  ) {
    return { kind: 'duet_moved', ordinal: 0 };
  }

  if (!goodMoment || facts.replyOwed) return null;
  const ordinal = facts.sends.filter((send) => send.kind === 'story_waiting').length;
  const wait = WAITING_AFTER_MS[ordinal];
  if (wait === undefined || at - away < wait) return null;
  return { kind: 'story_waiting', ordinal };
}
