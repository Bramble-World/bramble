/**
 * How a person sees the player: three hidden scales and a few words.
 *
 * Pure: no database, no clock, so the arithmetic every write goes through is
 * tested on its own. Players never see these numbers. Later units show one
 * closeness bar and the `line`; the writer reads all three, so it can tell a
 * friend who loves you but doesn't trust you from one who is simply distant.
 */

import { noDashes } from '@/lib/ai/noDashes';

export const STANDING_MIN = 0;
export const STANDING_MAX = 100;

/**
 * The most one decision can move any scale, either way. A model asked to score
 * a feeling overreacts; one beat should nudge a relationship, and a run of
 * beats should be what breaks or mends it.
 */
export const MAX_STEP = 10;

/** People the consequence step may move per decision, as with relationship states. */
export const MAX_STANDING_UPDATES = 3;
/** New facts one decision may record about one person. */
export const MAX_NEW_FACTS = 2;
/** Facts kept per person, newest first; older ones are dropped. */
export const MAX_FACTS_PER_PERSON = 30;
/** Longest `line`, `memory` or fact kept. The model is asked for far less. */
export const MAX_TEXT_CHARS = 200;

export type Standing = { closeness: number; trust: number; tension: number };
export type StandingDelta = Standing;

/**
 * Where someone starts, from what they are to the player.
 *
 * The keys are the relationship types iPhone onboarding stores (`premises.ts`)
 * plus the words templates use most; anything else starts neutral. A crush is
 * not yet close but not distrusted; an ex is history and friction.
 */
const BASELINES: Record<string, Standing> = {
  crush: { closeness: 35, trust: 50, tension: 30 },
  ex: { closeness: 30, trust: 30, tension: 55 },
  old_friend: { closeness: 55, trust: 60, tension: 25 },
  best_friend: { closeness: 75, trust: 70, tension: 20 },
  friend: { closeness: 60, trust: 60, tension: 20 },
  sibling: { closeness: 65, trust: 60, tension: 30 },
  parent: { closeness: 60, trust: 55, tension: 35 },
  boss: { closeness: 30, trust: 45, tension: 35 },
  teacher: { closeness: 35, trust: 55, tension: 20 },
  roommate: { closeness: 50, trust: 50, tension: 30 },
  stranger: { closeness: 10, trust: 40, tension: 15 },
  partner: { closeness: 75, trust: 65, tension: 25 },
};

/** The word that names a relationship, by kind: the phrase's head noun is looked up here. */
const HEAD_NOUNS: Record<string, string> = {
  friend: 'friend',
  bff: 'best_friend',
  crush: 'crush',
  ex: 'ex',
  sister: 'sibling',
  brother: 'sibling',
  sibling: 'sibling',
  twin: 'sibling',
  mom: 'parent',
  mum: 'parent',
  dad: 'parent',
  mother: 'parent',
  father: 'parent',
  parent: 'parent',
  stepmom: 'parent',
  stepdad: 'parent',
  boss: 'boss',
  manager: 'boss',
  teacher: 'teacher',
  professor: 'teacher',
  coach: 'teacher',
  roommate: 'roommate',
  flatmate: 'roommate',
  stranger: 'stranger',
  boyfriend: 'partner',
  girlfriend: 'partner',
  husband: 'partner',
  wife: 'partner',
  fiance: 'partner',
  fiancé: 'partner',
  fiancee: 'partner',
  fiancée: 'partner',
  partner: 'partner',
};

/** "lab partner" is a classmate, not a partner. */
const NOT_ROMANTIC = new Set(['lab', 'project', 'business', 'dance', 'study', 'tennis', 'debate']);

/** Where a relationship phrase's head ends and what qualifies it begins. */
const QUALIFIER = /,|\s(since|from|in|at|who|that|and|of|on|with|for)\s/;

export const NEUTRAL: Standing = { closeness: 40, trust: 50, tension: 25 };

/**
 * What kind of relationship a free-text type names, as one of the `BASELINES`
 * keys ("your older sister" → `sibling`, "ex-boyfriend" → `ex`, "your
 * girlfriend" → `partner`), or null when it reads as none of them. Read from
 * the phrase's head noun, never a substring ("boyfriend" isn't a friend), and
 * someone else's relation is nobody's ("your best friend's brother"). The one reading both the baseline and recasting
 * (`src/lib/life/recast.ts`) use, so they never disagree about who's who.
 */
export function relationshipKind(relationshipType: string | null | undefined): string | null {
  if (!relationshipType) return null;
  // "your lab partner, and your crush", "your best friend/roommate": each
  // clause read on its own. History wins wherever it is ("your friend, your
  // ex" is an ex); otherwise the first clause that names a kind.
  const kinds = relationshipType
    .toLowerCase()
    .replace(/’/g, "'")
    .split(/,|\/|\s+and\s+/)
    .map(clauseKind);
  if (kinds.includes('ex')) return 'ex';
  return kinds.find((kind) => kind !== null) ?? null;
}

/** One clause of a relationship phrase, read from its head noun. */
function clauseKind(clause: string): string | null {
  const phrase = clause.trim();
  if (!phrase) return null;
  // "ex-boyfriend", "your ex-friend": history first, whatever follows.
  if (/^((your|my|an?|the)\s+)?ex(\s|-|$)/.test(phrase)) return 'ex';
  // "your best friend since fourth grade": the head, before what qualifies it.
  const head = phrase.split(QUALIFIER)[0].trim();
  // "your best friend's brother" is someone else's: no kind of the reader's.
  if (head.includes("'")) return null;
  const words = head
    .replace(/^((your|my|an?|the)\s+)+/, '')
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!words.length) return null;
  const last = words[words.length - 1];
  const lastTwo = words.slice(-2).join('_');
  if (lastTwo === 'best_friend' || lastTwo === 'old_friend') return lastTwo;
  // Own keys only: "constructor" is no kind of relationship.
  const kind = Object.hasOwn(HEAD_NOUNS, last) ? HEAD_NOUNS[last] : undefined;
  if (!kind) return null;
  if (kind === 'partner' && last === 'partner' && NOT_ROMANTIC.has(words[words.length - 2] ?? '')) {
    return null;
  }
  return kind;
}

/** The standing someone starts from, read loosely from a free-text relationship type. */
export function baselineFor(relationshipType: string | null | undefined): Standing {
  const kind = relationshipKind(relationshipType);
  return kind ? BASELINES[kind] : NEUTRAL;
}

/** A model's step, made safe: whole, finite, and no bigger than `maxStep` (`MAX_STEP`). */
export function clampStep(step: number | null | undefined, maxStep: number = MAX_STEP): number {
  if (typeof step !== 'number' || !Number.isFinite(step)) return 0;
  return Math.max(-maxStep, Math.min(maxStep, Math.round(step)));
}

/**
 * The most the standings backfill may move a scale: what the choices it read
 * could have moved it live, `MAX_STEP` each, but never more than
 * `MAX_BACKFILL_STEP`. One look back over a whole story is a coarser judgment
 * than one decision at a time, so it starts people near where the story left
 * them, never at a scale's end on the strength of a summary.
 */
export const MAX_BACKFILL_STEP = 3 * MAX_STEP;

export function backfillStepLimit(answeredChoices: number): number {
  const choices = Math.max(0, Math.floor(answeredChoices));
  return Math.min(MAX_BACKFILL_STEP, choices * MAX_STEP);
}

export function clampScale(value: number): number {
  return Math.max(STANDING_MIN, Math.min(STANDING_MAX, Math.round(value)));
}

/**
 * A standing after a change, and what actually moved once the scale's ends are
 * reached (a +10 at 95 moves 5). The recorded delta is the real movement, so
 * the change log always adds up to the standing. `maxStep` is `MAX_STEP` for
 * one decision; the backfill passes its own (`backfillStepLimit`).
 */
export function applyDelta(
  current: Standing,
  step: StandingDelta,
  maxStep: number = MAX_STEP
): { after: Standing; moved: StandingDelta } {
  const after = {
    closeness: clampScale(current.closeness + clampStep(step.closeness, maxStep)),
    trust: clampScale(current.trust + clampStep(step.trust, maxStep)),
    tension: clampScale(current.tension + clampStep(step.tension, maxStep)),
  };
  return {
    after,
    moved: {
      closeness: after.closeness - current.closeness,
      trust: after.trust - current.trust,
      tension: after.tension - current.tension,
    },
  };
}

/** True when a change would record nothing: no movement and no new words. */
export function isEmptyChange(
  moved: StandingDelta,
  words: { line: string | null; memory: string | null; facts: string[] }
): boolean {
  return (
    moved.closeness === 0 &&
    moved.trust === 0 &&
    moved.tension === 0 &&
    words.line === null &&
    words.memory === null &&
    words.facts.length === 0
  );
}

/** A model's words, trimmed and capped; empty becomes null. */
export function cleanText(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_TEXT_CHARS ? `${trimmed.slice(0, MAX_TEXT_CHARS - 1)}…` : trimmed;
}

/**
 * A fact as it's kept: what they know, without the "knows" the prompt already
 * puts in front of it, lowercase at the start and without a closing full stop.
 * "Knows you still want the house." becomes "you still want the house".
 */
export function tidyFact(text: string | null | undefined): string | null {
  const cleaned = cleanText(text);
  if (!cleaned) return null;
  const bare = cleaned
    .replace(/^(?:(?:she|he|they)\s+)?knows(?:\s+(?:that\s+)?|$)/i, '')
    .replace(/\.$/, '')
    .trim();
  if (!bare) return null;
  // Only the plain opening words: a name at the start keeps its capital.
  return /^(you|your|you're|you've|you'd|you'll|the|a|an|about|that|how|what|why|where|when)\b/i.test(
    bare
  )
    ? bare[0].toLowerCase() + bare.slice(1)
    : bare;
}

/** New facts: tidied, de-duplicated against each other and what is known, capped. */
export function newFacts(proposed: readonly (string | null)[], known: readonly string[]): string[] {
  // Compared without dashes: new facts are written without them (noDashes.ts),
  // and one saved before that may still have one.
  const key = (fact: string) => noDashes(fact).toLowerCase();
  const seen = new Set(known.map((fact) => key(tidyFact(fact) ?? fact)));
  const kept: string[] = [];
  for (const raw of proposed) {
    const fact = tidyFact(raw);
    if (!fact || seen.has(key(fact))) continue;
    seen.add(key(fact));
    kept.push(fact);
    if (kept.length === MAX_NEW_FACTS) break;
  }
  return kept;
}

/** How a standing reads to the model: words, not numbers it would anchor on. */
export function describeStanding(standing: Standing): string {
  return [
    `closeness ${band(standing.closeness)}`,
    `trust ${band(standing.trust)}`,
    `tension ${band(standing.tension)}`,
  ].join(', ');
}

function band(value: number): string {
  if (value < 20) return 'very low';
  if (value < 40) return 'low';
  if (value < 60) return 'middling';
  if (value < 80) return 'high';
  return 'very high';
}

// ---------------------------------------------------------------------------
// Drift (stage 2, unit 1): people the player hasn't seen slowly sit further away

/** Days someone can go unseen before they start to drift. */
export const DRIFT_GRACE_DAYS = 3;
/** Closeness lost per full day unseen after the grace period. */
export const DRIFT_PER_DAY = 1;
/** Drift never takes closeness below the relationship's baseline minus this. */
export const DRIFT_BELOW_BASELINE = 10;
/** The most closeness drift can take since the last choice that moved them, written down or not. */
export const MAX_DRIFT = 15;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What drift reads of a person besides their standing. */
export type DriftPerson = {
  /** Their cast tier (`persons.cast_tier`): only the main cast drifts. */
  tier: 'main' | 'supporting' | 'extra' | null;
  /** What they are to the player, as stored: the floor is their baseline's. */
  relationshipType: string | null;
};

/** Closeness as of now, and how far drift has taken it. */
export type DriftedCloseness = {
  closeness: number;
  /** Closeness points drift has taken since they were last seen, not yet written down; 0 when none. */
  drift: number;
  /** Whole days since they were last in a beat the player played; 0 when unknown. */
  daysUnseen: number;
};

/**
 * Drift already written down since the last choice that moved them: how far
 * the stored closeness sits below where that choice left it.
 */
export function writtenDrift(row: { closeness: number; chosenCloseness?: number | null }): number {
  return Math.max(0, (row.chosenCloseness ?? row.closeness) - row.closeness);
}

/** Whole days unseen, 0 for an unknown or future `lastSeenAt`. */
export function daysUnseen(lastSeenAt: Date | null | undefined, now: Date): number {
  if (!lastSeenAt || !Number.isFinite(lastSeenAt.getTime())) return 0;
  return Math.max(0, Math.floor((now.getTime() - lastSeenAt.getTime()) / DAY_MS));
}

/**
 * Closeness as of `now`, drifted since they were last seen: the one rule every
 * standing is read through (`driftedStanding`, or this where only closeness is
 * read), so the bar, the prompts and the storyteller never disagree. Pure,
 * and worked out on read: nothing runs while the player is away.
 *
 * Only closeness drifts (trust and tension are memories), and only for the
 * main cast. After `DRIFT_GRACE_DAYS` unseen it falls `DRIFT_PER_DAY` a full
 * day, down to a floor: never below the relationship's baseline minus
 * `DRIFT_BELOW_BASELINE`, never more than `MAX_DRIFT` below where the last
 * choice left them (`chosenCloseness`, counting drift already written down),
 * and never below where they are if that's already lower (a stored closeness
 * under the floor doesn't drift at all). An unknown `lastSeenAt` drifts nothing.
 */
export function driftedCloseness(
  row: {
    closeness: number;
    /** Closeness as the last choice left it; null or absent reads as `closeness`. */
    chosenCloseness?: number | null;
    lastSeenAt: Date | null | undefined;
  },
  person: DriftPerson,
  now: Date
): DriftedCloseness {
  const unseen = daysUnseen(row.lastSeenAt, now);
  if (person.tier !== 'main' || !Number.isFinite(row.closeness)) {
    return { closeness: row.closeness, drift: 0, daysUnseen: unseen };
  }
  const due = Math.max(0, unseen - DRIFT_GRACE_DAYS) * DRIFT_PER_DAY;
  const chosen = row.chosenCloseness ?? row.closeness;
  const floor = Math.max(
    baselineFor(person.relationshipType).closeness - DRIFT_BELOW_BASELINE,
    chosen - MAX_DRIFT
  );
  const drift = Math.max(0, Math.min(due, row.closeness - floor));
  return { closeness: clampScale(row.closeness - drift), drift, daysUnseen: unseen };
}

/** A whole standing as of now (`driftedCloseness`): trust and tension never drift. */
export function driftedStanding(
  row: Standing & { chosenCloseness?: number | null; lastSeenAt: Date | null | undefined },
  person: DriftPerson,
  now: Date
): { standing: Standing; drift: number; daysUnseen: number } {
  const { closeness, drift, daysUnseen: unseen } = driftedCloseness(row, person, now);
  return {
    standing: { closeness, trust: row.trust, tension: row.tension },
    drift,
    daysUnseen: unseen,
  };
}
