import { createRng } from './deal/rng';

/**
 * How a life ends (the life game, unit B3). Pure: no database, no model.
 *
 * A life ends of **old age**, at an age rolled once by the server
 * (`rollFinalAge`), or **early**, from two causes only (`earlyEnd`):
 *
 * - `health`: the health bar is at zero after a second health crisis in a row;
 * - `accident`: a risky choice rolled a disaster, the server permitted it to
 *   be fatal (`fatalPermitted`) and the writer marked it fatal.
 *
 * Never before the character is 18, never for a guest, and an accident never
 * on the first disaster of a life. Every rate is a constant here, and the
 * simulation in `life-end.test.ts` reports the share of lives they end early.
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

/** How many health crises in a row, health never recovering between them, end a life. */
export const HEALTH_CRISES_TO_END = 2;

/**
 * The chance the server permits a risky choice's disaster to be fatal, where
 * the rules allow one at all. The writer then decides whether it fits; a mark
 * without the permit is ignored. Tuned by the simulation toward about one
 * life in five ending before old age.
 */
export const FATAL_PERMIT_CHANCE = 0.1;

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
 * Whether the server permits this disaster to be fatal: only a risky choice
 * that rolled a disaster, in a life that may end early and has had a disaster
 * before, and then only on the permit's own draw (seeded by the roll's seed,
 * so asking again says the same).
 */
export function fatalPermitted(
  facts: EarlyEndFacts & {
    risk: string;
    tier: string;
    /** Disasters rolled in the life before this one. */
    disastersBefore: number;
    /** The roll's seed. */
    seed: number;
  },
  chance: number = FATAL_PERMIT_CHANCE
): boolean {
  if (!mayEndEarly(facts)) return false;
  if (facts.risk !== 'risky' || facts.tier !== 'disaster') return false;
  if (facts.disastersBefore < DISASTERS_BEFORE_FATAL) return false;
  // Its own stream: never the draws the roll itself made from this seed.
  return createRng((facts.seed ^ 0x9e3779b9) >>> 0).next() < chance;
}

/**
 * Whether a settled outcome ends the life early, and why. The two causes and
 * nothing else:
 *
 * - `accident`: the writer marked it fatal and the server had permitted it;
 * - `health`: the beat was at least the second health crisis in a row
 *   (`healthCrisisRun`) and health is still at zero cells after its outcome.
 */
export function earlyEnd(
  facts: EarlyEndFacts & {
    /** The writer marked the outcome fatal. */
    markedFatal: boolean;
    /** `fatalPermitted` for this outcome. */
    fatalPermitted: boolean;
    /** Which health crisis in a row the beat answered was; 0 when it was none. */
    healthCrisisRun: number;
    /** Health's cells (0–10) after the outcome. */
    healthCells: number;
  }
): LifeEndReason | null {
  if (!mayEndEarly(facts)) return null;
  if (facts.markedFatal && facts.fatalPermitted) return 'accident';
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
