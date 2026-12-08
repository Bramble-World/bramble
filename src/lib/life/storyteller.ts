/**
 * The storyteller (unit 6 of the life build): which story comes next when one
 * ends, chosen for the player's life rather than at random. Pure: state in, a
 * ranked choice out, so every rule is tested on its own; the reads around it
 * are `src/lib/services/life/storyteller.service.ts`.
 *
 * What it weighs, in order:
 *
 * 1. The player's own stories (from ChatGPT, or their side of a story for two)
 *    come first, exactly as before: the storyteller only picks when none is
 *    waiting.
 * 2. Unfinished business: someone in the main cast who is hurt or drifting gets
 *    a story with a role for them (the repair arc), and recasting puts them in
 *    it. Never without recasting, never the same person twice in a row, and
 *    nobody new is invented when nothing fits. Someone only drift has made
 *    distant (not seen in a while, nothing else wrong) gets one too (`drift`),
 *    as someone reaching out, but at most once in `DRIFT_PICK_EVERY` stories,
 *    so a returning player doesn't get only "we drifted apart" stories.
 * 3. Reconnect (unit 7, where "your life" covers the player too): when their
 *    social standing is low, a story with a role for someone in their main
 *    cast they haven't just seen, so that person reaches out. Recasting puts
 *    them in it. Never without recasting, never someone a repair arc is for.
 * 4. Tension then relief: after a heavy story something lighter, after a light
 *    one a twist; and while the player's mood is low, something light, as
 *    after a heavy story. Never two crises on the same person in a row: after
 *    a heavy story, anyone who was in it is kept out of a story that may be
 *    heavy.
 *
 * Then the usual order: players' stories before seeds, the best fit for the
 * main cast, and the deck's own (random) order.
 */
import { HOOK_MAX_CHARS } from '@/lib/pool/template';
import { mentions } from './recast';
import { firstName } from './shown';
import type { Standing } from './standing';

/** How heavy a story is, judged once per story (`story_templates.weight`). */
export const STORY_WEIGHTS = ['light', 'twist', 'heavy'] as const;
export type StoryWeight = (typeof STORY_WEIGHTS)[number];

/**
 * Why a next story was picked. A code, logged and counted, never text. Kept on
 * the session as `next_pick_reason`, whose enum must list the same values.
 */
export const PICK_REASONS = [
  'chatgpt',
  'duet',
  'repair',
  'reconnect',
  'drift',
  'relief',
  'twist',
  'fit',
  'deck',
  'resume',
] as const;
export type PickReason = (typeof PICK_REASONS)[number];

/** Whether the storyteller picks for this player: the switch covers them, and so does life state. */
export function storytellerCovers({
  rollout,
  lifeState,
  isAdmin,
}: {
  rollout: 'admins' | 'on' | 'off';
  /** Whether `LIFE_STATE` covers the player: without standings there's nothing to weigh. */
  lifeState: boolean;
  isAdmin: boolean;
}): boolean {
  if (rollout === 'off' || !lifeState) return false;
  return rollout === 'on' || isAdmin;
}

// ---------------------------------------------------------------------------
// Who's hurt

/** One change to someone's standing, as the storyteller reads it. */
export type StandingChange = {
  storylineId: string | null;
  closenessDelta: number;
  trustDelta: number;
  tensionDelta: number;
  closenessAfter: number;
};

/** Someone in the player's main cast. */
export type CastMember = {
  personId: string;
  /** What kind of relationship they are to the player (`relationshipKind`), or null. */
  kind: string | null;
  /** Where they stand now; null when nothing has ever moved it. */
  standing: Standing | null;
  /** Where they started, from what they are to the player (`baselineFor`). */
  baseline: Standing;
  /** Their changes, newest first: choices' and the backfill's, never drift's. */
  changes: StandingChange[];
  /**
   * Drift since the last choice that moved them: `points` not yet written
   * down (`driftedCloseness`; `standing` is already drifted by it) and
   * `written` already written down (`writtenDrift`). Absent when neither.
   */
  drift?: { points: number; daysUnseen: number; written?: number };
};

/** Closeness lost from their best, in points, that reads as drifting. */
export const CLOSENESS_DROP = 15;
/** Tension at or above which things are unresolved. */
export const HIGH_TENSION = 65;
/** Of their last few changes, how many moved them further away. */
const FURTHER_OF = 3;
const FURTHER_AT = 2;
/** Net closeness + trust − tension over the last story at or below which it ended badly with them. */
export const ENDED_BADLY = -10;

/** Drift, in closeness points, at which someone unseen reads as drifting. */
export const DRIFTING_POINTS = 5;
/** Days unseen at which someone drifted reads as drifting. */
export const DRIFTING_DAYS = 7;
/** At most one drift-only repair (`drift`) in this many picks. */
export const DRIFT_PICK_EVERY = 3;

export type HurtSignal = 'drop' | 'further' | 'tension' | 'ended_badly' | 'drifting';

/**
 * Whether someone is hurt or drifting, and how much: closeness fallen from its
 * best (drift included), their last changes moving them further away, high
 * tension, the story that just ended going badly with them, or drifting for
 * not being seen (`DRIFTING_POINTS` of drift and `DRIFTING_DAYS` unseen).
 * Someone who never moved isn't.
 */
export function hurt(
  member: CastMember,
  lastStorylineId: string | null
): { signals: HurtSignal[]; score: number } {
  const now = member.standing;
  if (!now) return { signals: [], score: 0 };
  const signals: HurtSignal[] = [];

  const best = Math.max(member.baseline.closeness, ...member.changes.map((c) => c.closenessAfter));
  const drop = best - now.closeness;
  if (drop >= CLOSENESS_DROP) signals.push('drop');

  const further = member.changes
    .slice(0, FURTHER_OF)
    .filter((change) => change.closenessDelta < 0).length;
  if (further >= FURTHER_AT) signals.push('further');

  if (now.tension >= HIGH_TENSION) signals.push('tension');

  const drift = member.drift;
  if (drift && drift.points >= DRIFTING_POINTS && drift.daysUnseen >= DRIFTING_DAYS) {
    signals.push('drifting');
  }

  const inLast = lastStorylineId
    ? member.changes.filter((change) => change.storylineId === lastStorylineId)
    : [];
  const net = inLast.reduce((sum, c) => sum + c.closenessDelta + c.trustDelta - c.tensionDelta, 0);
  const endedBadly = inLast.length > 0 && net <= ENDED_BADLY;
  if (endedBadly) signals.push('ended_badly');

  if (!signals.length) return { signals, score: 0 };
  const score =
    Math.max(0, drop) +
    Math.max(0, now.tension - 50) +
    (signals.includes('further') ? 10 : 0) +
    (endedBadly ? 15 : 0);
  return { signals, score };
}

/**
 * Whether only drift makes someone hurt: with their standing as the last
 * choice left it (drift written down or not undone), nothing would be wrong.
 * Such a repair is a `drift` pick, and capped.
 */
export function onlyDrift(member: CastMember, lastStorylineId: string | null): boolean {
  const points = (member.drift?.points ?? 0) + (member.drift?.written ?? 0);
  if (points <= 0 || !member.standing) return false;
  const undrifted: CastMember = {
    ...member,
    standing: { ...member.standing, closeness: member.standing.closeness + points },
    drift: undefined,
  };
  return (
    hurt(member, lastStorylineId).signals.length > 0 &&
    hurt(undrifted, lastStorylineId).signals.length === 0
  );
}

/** Whether a drift-only repair was one of the last `DRIFT_PICK_EVERY - 1` picks. */
export function driftPickedRecently(recentPicks: readonly (PickReason | null)[]): boolean {
  return recentPicks.slice(0, DRIFT_PICK_EVERY - 1).includes('drift');
}

// ---------------------------------------------------------------------------
// The pick

/** A pool story the next one may be. */
export type DeckStory = {
  templateId: string;
  origin: 'seed' | 'reborn' | 'reddit';
  /** Null until judged: neither heavy nor light as far as anyone knows. */
  weight: StoryWeight | null;
  /** The kind of relationship each role is to the player (`relationshipKind`), in order. */
  kinds: (string | null)[];
};

/** The story that just ended. */
export type LastStory = {
  storylineId: string | null;
  /** Its template's weight; null for a story with none (the scripted first one) or not judged. */
  weight: StoryWeight | null;
  /** The player's people in it, never the player. */
  personIds: string[];
  /** Who it was picked to repair, if it was. */
  repairedPersonId: string | null;
};

/**
 * What the storyteller reads of the player's own life (`lifeStatsFor`), or
 * null when "your life" doesn't cover them: then it picks exactly as before.
 */
export type LifeSteer = {
  /** Social standing is low (`favoursReconnect`): someone of theirs reaches out. */
  reconnect: boolean;
  /** Mood is low (`moodIsLow`): something light next. */
  lowMood: boolean;
};

export type StorytellerState = {
  /** A story written for this player and waiting: it goes first, whatever else. */
  own: { templateId: string; origin: 'chatgpt' | 'duet' } | null;
  last: LastStory;
  mainCast: CastMember[];
  /** Whether this player's next stories are recast: without it, none of their people can be in one. */
  recasts: boolean;
  /** The pool's candidates, in the usual order (players' stories first, then random). */
  deck: DeckStory[];
  /** The player's mood and social standing, when "your life" covers them. */
  life?: LifeSteer | null;
  /**
   * Why the player's earlier next stories were picked, newest first (the
   * story that just ended's own pick first): at most one `drift` in
   * `DRIFT_PICK_EVERY`. Absent: none.
   */
  recentPicks?: readonly (PickReason | null)[];
};

export type StoryPick = {
  templateId: string;
  reason: PickReason;
  /** The person the story is for (a repair arc): recasting casts them. */
  focusPersonId: string | null;
  /** People recasting must leave out: they were in a crisis just now, and this one may be another. */
  avoidPersonIds: string[];
};

/** Which weights come first after a story of each weight. A twist, or not knowing, prefers nothing. */
const AFTER: Record<StoryWeight, (StoryWeight | null)[]> = {
  heavy: ['light', 'twist', null, 'heavy'],
  light: ['twist', 'heavy', null, 'light'],
  twist: [],
};

/**
 * How well a story's weight follows the last: lower is better. While the
 * player's mood is low, something light comes first whatever came before, as
 * after a heavy story.
 */
function toneRank(last: StoryWeight | null, weight: StoryWeight | null, lowMood: boolean): number {
  const order = lowMood ? AFTER.heavy : last ? AFTER[last] : [];
  return order.length ? order.indexOf(weight) : 0;
}

/** May be heavy: judged heavy, or not judged at all. */
const mayBeHeavy = (weight: StoryWeight | null) => weight !== 'light' && weight !== 'twist';

/** How many of the main cast's kinds of relationship a story has a role for, leaving out `avoid`. */
function fit(story: DeckStory, cast: CastMember[], avoid: string[]): number {
  const wanted = new Set(
    cast
      .filter((m) => !avoid.includes(m.personId))
      .map((m) => m.kind)
      .filter((k): k is string => !!k)
  );
  return [...wanted].filter((kind) => story.kinds.includes(kind)).length;
}

/**
 * The person to repair and the stories that can carry it, or null: the most
 * hurt in the main cast with a story that has a role of their kind, not the
 * one the last story repaired, and never a story that may be heavy right after
 * a heavy one they were in. Someone only drift has hurt (`onlyDrift`) is a
 * `drift` repair, and is passed over while one was picked lately
 * (`driftPickedRecently`).
 */
function repairArc(
  state: StorytellerState
): { personId: string; stories: Set<string>; onlyDrift: boolean } | null {
  if (!state.recasts) return null;
  const capped = driftPickedRecently(state.recentPicks ?? []);
  const hurtFirst = state.mainCast
    .filter((m) => m.kind && m.personId !== state.last.repairedPersonId)
    .map((m) => ({
      member: m,
      ...hurt(m, state.last.storylineId),
      onlyDrift: onlyDrift(m, state.last.storylineId),
    }))
    .filter((h) => h.signals.length > 0 && !(capped && h.onlyDrift))
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.member.personId < b.member.personId ? -1 : a.member.personId > b.member.personId ? 1 : 0)
    );
  for (const { member, onlyDrift: driftOnly } of hurtFirst) {
    const crisisJustNow =
      state.last.weight === 'heavy' && state.last.personIds.includes(member.personId);
    const stories = state.deck.filter(
      (story) => story.kinds.includes(member.kind) && !(crisisJustNow && mayBeHeavy(story.weight))
    );
    if (stories.length) {
      return {
        personId: member.personId,
        stories: new Set(stories.map((s) => s.templateId)),
        onlyDrift: driftOnly,
      };
    }
  }
  return null;
}

/**
 * Who reaches out when the player's social standing is low, and the stories
 * that can carry it, or null: someone in the main cast with a story that has a
 * role of their kind, not the person a repair arc is for, those not in the
 * story that just ended first, then the furthest off. As with a repair, never
 * a story that may be heavy right after a heavy one they were in.
 */
function reconnectArc(
  state: StorytellerState,
  repairing: string | null
): { personId: string; stories: Set<string> } | null {
  if (!state.recasts || !state.life?.reconnect) return null;
  const closeness = (m: CastMember) => (m.standing ?? m.baseline).closeness;
  const seen = (m: CastMember) => (state.last.personIds.includes(m.personId) ? 1 : 0);
  const candidates = state.mainCast
    .filter((m) => m.kind && m.personId !== repairing)
    .sort(
      (a, b) =>
        seen(a) - seen(b) ||
        closeness(a) - closeness(b) ||
        (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0)
    );
  for (const member of candidates) {
    const crisisJustNow =
      state.last.weight === 'heavy' && state.last.personIds.includes(member.personId);
    const stories = state.deck.filter(
      (story) => story.kinds.includes(member.kind) && !(crisisJustNow && mayBeHeavy(story.weight))
    );
    if (stories.length) {
      return { personId: member.personId, stories: new Set(stories.map((s) => s.templateId)) };
    }
  }
  return null;
}

/**
 * Every story in the deck, best first, each with why and who it's for. The
 * player's own story isn't here: `pickNext` puts it first.
 */
export function rankDeck(state: StorytellerState): StoryPick[] {
  const repair = repairArc(state);
  const reconnect = reconnectArc(state, repair?.personId ?? null);
  const last = state.last.weight;
  const lowMood = state.life?.lowMood ?? false;
  return state.deck
    .map((story, index) => {
      const repairs = repair?.stories.has(story.templateId) ?? false;
      const reconnects = !repairs && (reconnect?.stories.has(story.templateId) ?? false);
      const avoid = last === 'heavy' && mayBeHeavy(story.weight) ? state.last.personIds : [];
      const tone = toneRank(last, story.weight, lowMood);
      const fits = state.recasts ? fit(story, state.mainCast, avoid) : 0;
      const reason: PickReason = repairs
        ? repair!.onlyDrift
          ? 'drift'
          : 'repair'
        : reconnects
          ? 'reconnect'
          : (last === 'heavy' && tone <= 1) || (lowMood && story.weight === 'light')
            ? 'relief'
            : !lowMood && last === 'light' && tone === 0
              ? 'twist'
              : fits > 0
                ? 'fit'
                : 'deck';
      return {
        pick: {
          templateId: story.templateId,
          reason,
          focusPersonId: repairs ? repair!.personId : reconnects ? reconnect!.personId : null,
          avoidPersonIds: [...avoid],
        },
        keys: [
          repairs ? 0 : reconnects ? 1 : 2,
          tone,
          story.origin === 'reborn' ? 0 : 1,
          -fits,
          index,
        ],
      };
    })
    .sort((a, b) => {
      for (let i = 0; i < a.keys.length; i++) {
        if (a.keys[i] !== b.keys[i]) return a.keys[i] - b.keys[i];
      }
      return 0;
    })
    .map(({ pick }) => pick);
}

/** The next story: the player's own if one is waiting, otherwise the deck's best. Null when there's nothing. */
export function pickNext(state: StorytellerState): StoryPick | null {
  if (state.own) {
    return {
      templateId: state.own.templateId,
      reason: state.own.origin === 'duet' ? 'duet' : 'chatgpt',
      focusPersonId: null,
      avoidPersonIds: [],
    };
  }
  return rankDeck(state)[0] ?? null;
}

// ---------------------------------------------------------------------------
// The shelf (the season swap, next.service.ts)

/** At most this many seasons wait on a player's shelf: shelving another drops the oldest. */
export const MAX_SHELVED = 2;
/** A season shelved longer ago than this isn't taken up again. */
export const SHELF_DAYS = 30;
const SHELF_MS = SHELF_DAYS * 24 * 60 * 60 * 1000;

export type ShelvedSeason = { sessionId: string; shelvedAt: Date };

/**
 * What comes next after a story ends, in order: the player's own story (from
 * ChatGPT, or their side of a story for two), then the newest season they
 * shelved for one in the last `SHELF_DAYS` (`resume`), then the deck
 * (`pickNext`: repair arcs and the rest). Pure; whether or not the storyteller
 * covers the player.
 */
export function nextInOrder(
  state: { own: boolean; shelf: readonly ShelvedSeason[] },
  now: Date
): { kind: 'own' } | { kind: 'resume'; sessionId: string } | { kind: 'deck' } {
  if (state.own) return { kind: 'own' };
  const resume = resumable(state.shelf, now);
  return resume ? { kind: 'resume', sessionId: resume.sessionId } : { kind: 'deck' };
}

/** The newest shelved season shelved within `SHELF_DAYS`, or null. */
export function resumable(shelf: readonly ShelvedSeason[], now: Date): ShelvedSeason | null {
  return (
    [...shelf]
      .filter((s) => now.getTime() - s.shelvedAt.getTime() <= SHELF_MS)
      .sort((a, b) => b.shelvedAt.getTime() - a.shelvedAt.getTime())[0] ?? null
  );
}

/** The seasons to drop from a shelf so at most `MAX_SHELVED` stay: the oldest. */
export function shelfOverflow(shelf: readonly ShelvedSeason[]): string[] {
  return [...shelf]
    .sort((a, b) => b.shelvedAt.getTime() - a.shelvedAt.getTime())
    .slice(MAX_SHELVED)
    .map((s) => s.sessionId);
}

/** A resumed season's teaser: the hook it was shelved on. */
export function resumeTeaser(hook: string | null): string {
  return hook ? `previously: ${hook}` : 'previously…';
}

/** `days_shelved` as analytics counts it: a bucket, never a date. */
export function daysShelvedBucket(
  shelvedAt: Date,
  now: Date
): '0' | '1' | '2-6' | '7-13' | '14-30' {
  const days = Math.floor((now.getTime() - shelvedAt.getTime()) / (24 * 60 * 60 * 1000));
  if (days <= 0) return '0';
  if (days === 1) return '1';
  if (days < 7) return '2-6';
  if (days < 14) return '7-13';
  return '14-30';
}

/** What's logged for a pick: the reason, and for a repair, a drift or a reconnect the person's id. Never a name. */
export function reasonCode(pick: Pick<StoryPick, 'reason' | 'focusPersonId'>): string {
  return (pick.reason === 'repair' || pick.reason === 'drift' || pick.reason === 'reconnect') &&
    pick.focusPersonId
    ? `${pick.reason}:${pick.focusPersonId}`
    : pick.reason;
}

// ---------------------------------------------------------------------------
// The teaser: the one line of what's coming

/** The teaser's longest. It's one short line on an 8 s card. */
export const TEASER_MAX_CHARS = 70;

/** When nothing else can be said safely. */
export const GENERIC_TEASER = 'something new is starting.';

/** Words that are also what someone is ("your mom"): fine in a teaser whoever's cast. */
const ROLE_WORDS = new Set([
  'mom',
  'mum',
  'dad',
  'mother',
  'father',
  'grandma',
  'grandpa',
  'nan',
  'nana',
]);

/** Whether a line names someone: their whole name or their first name, as a word, any case. */
function namesSomeone(line: string, name: string): boolean {
  const first = firstName(name);
  if (ROLE_WORDS.has(first.toLowerCase())) return false;
  return mentions(line, name) || (first.length > 1 && mentions(line, first));
}

/**
 * A teaser as it's kept: one line, lowercase, at most `TEASER_MAX_CHARS`, and
 * naming nobody in `unmet` (people the player hasn't met, or who aren't in the
 * story). Null when it isn't one.
 */
export function cleanTeaser(
  text: string | null | undefined,
  unmet: readonly string[],
  max = TEASER_MAX_CHARS
): string | null {
  if (typeof text !== 'string') return null;
  const line = text.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!line || line.length > max) return null;
  if (unmet.some((name) => namesSomeone(line, name))) return null;
  return line;
}

/**
 * The teaser a next story's card shows: the recast's line (written about the
 * player's own people), else the story's own (judged with its weight, naming
 * nobody), else its hook when that names only people the player has met
 * (`metNames`: the people it was recast with, the other player of a story for
 * two), else `GENERIC_TEASER`. Never null.
 */
export function chooseTeaser({
  recastTeaser,
  templateTeaser,
  content,
  metNames,
}: {
  recastTeaser: string | null;
  templateTeaser: string | null;
  content: { hook: string; cast: { name: string }[] };
  metNames: string[];
}): string {
  if (recastTeaser) return recastTeaser;
  if (templateTeaser) return templateTeaser;
  const met = new Set(metNames.map((n) => n.trim().toLowerCase()));
  const unmet = content.cast.map((m) => m.name).filter((n) => !met.has(n.trim().toLowerCase()));
  // The hook is already the card's one line, so it keeps its own limit.
  return cleanTeaser(content.hook, unmet, HOOK_MAX_CHARS) ?? GENERIC_TEASER;
}
