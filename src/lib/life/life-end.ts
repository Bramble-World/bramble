import { createRng } from './deal/rng';

/**
 * How a life ends (the life game, unit B3). Pure: no database, no model.
 *
 * A life ends of **old age**, at an age rolled once by the server
 * (`rollFinalAge`), or **early**, from two causes only (`earlyEnd`):
 *
 * - `health`: the health bar is at zero after a second health crisis in a row;
 * - `accident`: a risky choice the player picked from what was offered rolled
 *   a disaster, and the server decided it was fatal (`disasterIsFatal`).
 *
 * Both are the server's decisions alone: no writer chooses whether a life
 * ends, it is told, and when its words have to be made safe (`withoutTwist`)
 * a fatal outcome's line still says it was fatal. Never before the character
 * is 18, never for a guest. An accident never on the first disaster of a
 * life, never from a reply the player typed, and never on a fork, the
 * stage's turning point, a health crisis or a death in the cast. Health's
 * crises come two situations apart only from 18, when their count starts
 * fresh (`crisisDue`). Every rate is a constant here, and the simulation in
 * `life-end.test.ts` reports the share of lives they end early.
 */

/** Why a life ended. Fixed codes: safe to log and to send. */
export const LIFE_END_REASONS = ['old_age', 'health', 'accident'] as const;
export type LifeEndReason = (typeof LIFE_END_REASONS)[number];

/** The youngest and oldest a life of old age ends. */
export const FINAL_AGE_MIN = 78;
export const FINAL_AGE_MAX = 95;
/** How many years of that range the health bar decides (0 at empty, all of them at full). */
export const FINAL_AGE_HEALTH_YEARS = 6;

/**
 * The age a life ends at of old age: 78 to 95, weighted by the health bar
 * (0–100) when it is rolled. Health moves the whole range up by up to six
 * years, and luck adds up to eleven more, so a healthy character usually
 * outlives a sick one and never by rule.
 */
export function rollFinalAge(health: number, seed: number): number {
  const held = Math.max(0, Math.min(100, health));
  const fromHealth = Math.round((held / 100) * FINAL_AGE_HEALTH_YEARS);
  const luck = createRng(seed).int(0, FINAL_AGE_MAX - FINAL_AGE_MIN - FINAL_AGE_HEALTH_YEARS);
  return Math.max(FINAL_AGE_MIN, Math.min(FINAL_AGE_MAX, FINAL_AGE_MIN + fromHealth + luck));
}

/**
 * A **health crisis** is a situation the server makes about the health bar
 * being empty: zero cells of ten, which is under 5 of 100 (`crisisDue`).
 *
 * - The first comes on the very next situation after an outcome empties it.
 * - If the bar is still empty, the second comes `HEALTH_CRISIS_AGAIN_AFTER`
 *   situations after the first: one ordinary situation between them, whose
 *   outcome is a chance to recover. Only from 18: before that health's
 *   crisis comes back like any bar's, and at 18 the count starts fresh.
 * - If any outcome in between lifts the bar off zero, the count starts again:
 *   the next time it empties is a first crisis.
 * - The life ends when the bar is still at zero after the outcome of the
 *   `HEALTH_CRISES_TO_END`th crisis in a row (the second).
 *
 * Every other bar's crisis is said once and again six situations later
 * (`CRISIS_AGAIN_AFTER`), and never ends a life.
 */
export const HEALTH_CRISES_TO_END = 2;
/** How many situations after a health crisis the next one comes, while health is still empty. */
export const HEALTH_CRISIS_AGAIN_AFTER = 2;

/**
 * The chance a disaster is fatal, where the rules allow one at all. **A
 * tuning number**, with no meaning of its own: it is set so that about one
 * life in five ends before old age in the simulation (`life-end.test.ts`),
 * and is the one constant to turn if real play comes out differently.
 */
export const FATAL_CHANCE = 0.05;

/** How many disasters a life must already have had before one can be fatal. */
export const DISASTERS_BEFORE_FATAL = 1;

/** No life ends early before this age. */
export const EARLY_END_MIN_AGE = 18;

/** What the rules read of the life when a choice's outcome is settled. */
export type EarlyEndFacts = {
  /** The character's age at the beat answered. */
  age: number;
  /** A guest never loses a life. */
  guest: boolean;
};

/** Whether this life may end early at all right now: an adult's, and an account's. */
export function mayEndEarly(facts: EarlyEndFacts): boolean {
  return facts.age >= EARLY_END_MIN_AGE && !facts.guest;
}

/**
 * Whether this outcome is fatal: the server's decision, and the only one.
 * Only a risky choice the player picked from what was offered (never a reply
 * they typed, which is rolled as risky but is their own words) that rolled a
 * disaster, in a life that may end early and has had a disaster before, and
 * then on its own draw (seeded by the roll's seed, so asking again says the
 * same). Never in a situation that is already something else: a fork, the
 * stage's turning point, a health crisis (health has its own way to end a
 * life) or a death in the cast. The writer is told and writes it as such; it
 * has no say.
 */
export function disasterIsFatal(
  facts: EarlyEndFacts & {
    risk: string;
    tier: string;
    /** The answer was a reply the player typed, not a choice offered. */
    typed: boolean;
    /** Disasters rolled in the life before this one. */
    disastersBefore: number;
    /** The roll's seed. */
    seed: number;
    /** What the situation answered already was (`life_marks`, its kind). */
    situation: { fork: boolean; turningPoint: boolean; healthCrisis: boolean; death: boolean };
  },
  chance: number = FATAL_CHANCE
): boolean {
  if (!mayEndEarly(facts)) return false;
  if (facts.typed) return false;
  const { fork, turningPoint, healthCrisis, death } = facts.situation;
  if (fork || turningPoint || healthCrisis || death) return false;
  if (facts.risk !== 'risky' || facts.tier !== 'disaster') return false;
  if (facts.disastersBefore < DISASTERS_BEFORE_FATAL) return false;
  // Its own stream: never the draws the roll itself made from this seed.
  return createRng((facts.seed ^ 0x9e3779b9) >>> 0).next() < chance;
}

/**
 * Whether a settled outcome ends the life early, and why. The two causes and
 * nothing else:
 *
 * - `accident`: the server decided the disaster was fatal (`disasterIsFatal`);
 * - `health`: the beat was at least the second health crisis in a row
 *   (`healthCrisisRun`) and health is still at zero cells after its outcome.
 */
export function earlyEnd(
  facts: EarlyEndFacts & {
    /** `disasterIsFatal` for this outcome, as kept on the beat. */
    fatal: boolean;
    /** Which health crisis in a row the beat answered was; 0 when it was none. */
    healthCrisisRun: number;
    /** Health's cells (0–10) after the outcome. */
    healthCells: number;
  }
): LifeEndReason | null {
  if (!mayEndEarly(facts)) return null;
  if (facts.fatal) return 'accident';
  if (facts.healthCrisisRun >= HEALTH_CRISES_TO_END && facts.healthCells === 0) return 'health';
  return null;
}

/**
 * Which health crisis in a row this situation is: one more than the last
 * when health has stayed empty since (its crisis is announced again), 1 when
 * it has just emptied, 0 when this situation is no health crisis.
 */
export function healthCrisisRun(input: {
  /** This situation is a crisis about health (`crisisDue`). */
  healthDue: boolean;
  /** Health's crisis was already on record: it has not recovered since. */
  stillEmpty: boolean;
  /** The run the last health crisis was. */
  lastRun: number;
}): number {
  if (!input.healthDue) return 0;
  return input.stillEmpty ? Math.max(1, input.lastRun) + 1 : 1;
}

/** How each reason is said in a plain phrase when the writer's can't be used. */
export const END_PHRASES: Record<LifeEndReason, string> = {
  old_age: 'of old age',
  health: 'when your health gave out',
  accident: 'in an accident',
};
