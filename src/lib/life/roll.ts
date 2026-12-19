import { z } from 'zod';
import { createRng } from './deal/rng';
import { BARS, type Bar, type Bars } from './deal/types';

/**
 * The roll (the life game): how a choice in a life comes out.
 *
 * The writer offers choices and marks what each one is (`ChoiceStakes`); the
 * player picks; the server rolls a tier here. The model never chooses the
 * outcome or the odds: it is told the tier as a fact and writes what happened.
 * The odds are tilted, never decided, by the character's bars, their gift and
 * how close they are to whoever the choice involves, so a strong hand wins
 * more often and can still lose.
 *
 * Pure and seeded: the same stakes, facts and seed always give the same roll,
 * and the seed is stored with the roll (`turn_choices.roll`), so a roll can be
 * re-read and re-checked but is never made twice.
 */

/** Best to worst. The app is told three (`wireTier`). */
export const TIERS = ['great', 'fine', 'bad', 'disaster'] as const;
export type Tier = (typeof TIERS)[number];

/** How much a choice puts on the line, as the writer marked it. */
export const RISKS = ['safe', 'some', 'risky'] as const;
export type Risk = (typeof RISKS)[number];

/** What the writer says a choice is. Stored on the choice, never sent to the app. */
export type ChoiceStakes = {
  risk: Risk;
  /** The bar the choice mostly rides on, or null when none in particular. */
  leansOn: Bar | null;
  /** The character (id) the choice turns on, or null. */
  involves: string | null;
  /** Whether it plays to the character's gift. */
  usesGift: boolean;
  /**
   * Set when picking this is a romantic move by the character: who it is
   * toward. The first such choice picked decides who they are into
   * (`intoFromChoice`). Null for every other choice.
   */
  romance: Romance | null;
  /**
   * The writer marked this a romantic move without saying who it was toward
   * (`romanceUnstated`, cast-kind.ts), so the mark was dropped: `romance` is
   * null. Kept so the next situation's writer can be told.
   */
  romanceDropped?: boolean;
};

/** Who a romantic move is toward, as the writer marks it. */
export const ROMANCE = ['men', 'women'] as const;
export type Romance = (typeof ROMANCE)[number];

/** A choice with nothing marked: a typed reply, or stakes that can't be read. */
export const DEFAULT_STAKES: ChoiceStakes = {
  risk: 'some',
  leansOn: null,
  involves: null,
  usesGift: false,
  romance: null,
};

const stakesSchema = z.object({
  risk: z.enum(RISKS),
  leansOn: z.enum(BARS).nullable(),
  involves: z.string().nullable(),
  usesGift: z.boolean(),
  // Absent on stakes stored before it existed: no mark.
  romance: z.enum(ROMANCE).nullable().default(null),
  romanceDropped: z.boolean().optional(),
});

/** Stored stakes, or `DEFAULT_STAKES` when there are none or they can't be read. */
export function readStakes(value: unknown): ChoiceStakes {
  const parsed = stakesSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_STAKES;
}

/** What the odds are tilted by, read when the choice is picked. */
export type RollFacts = {
  bars: Bars;
  /** Closeness (0–100) to whoever the choice involves; null when no one, or unknown. */
  closeness: number | null;
};

/**
 * The odds with nothing tilting them, in parts per hundred. A safe choice is
 * mostly ordinary; a risky one is likelier to go very well and likelier still
 * to go badly.
 */
export const BASE_ODDS: Record<Risk, Record<Tier, number>> = {
  safe: { great: 10, fine: 70, bad: 18, disaster: 2 },
  some: { great: 18, fine: 47, bad: 27, disaster: 8 },
  risky: { great: 22, fine: 28, bad: 32, disaster: 18 },
};

/** The most each thing can tilt. Together they can reach, and are held to, ±1. */
export const TILT = {
  /** The bar the choice leans on, at 0 or 100. */
  bar: 0.5,
  /** With no bar leaned on: the four bars' average, at 0 or 100. */
  bars: 0.25,
  /** A choice that plays to the gift. */
  gift: 0.35,
  /** Closeness to whoever it involves, at 0 or 100. */
  closeness: 0.35,
} as const;

/** How hard a full tilt (±1) pushes each tier's weight: `weight × e^(push × tilt)`. */
export const TILT_PUSH: Record<Tier, number> = { great: 0.7, fine: 0.2, bad: -0.4, disaster: -0.7 };

/**
 * On a risky choice only: the chance it comes off against everything, before
 * the odds are even looked at. The same at rock bottom as at the top.
 */
export const LONG_SHOT_CHANCE = 0.04;

const centred = (value: number) => (Math.max(0, Math.min(100, value)) - 50) / 50;

/** How far the odds lean, from -1 (everything against) to 1 (everything for). */
export function tiltOf(stakes: ChoiceStakes, facts: RollFacts): number {
  const bars = stakes.leansOn
    ? centred(facts.bars[stakes.leansOn]) * TILT.bar
    : centred(BARS.reduce((sum, bar) => sum + facts.bars[bar], 0) / BARS.length) * TILT.bars;
  const gift = stakes.usesGift ? TILT.gift : 0;
  const closeness =
    stakes.involves !== null && facts.closeness !== null
      ? centred(facts.closeness) * TILT.closeness
      : 0;
  const tilt = bars + gift + closeness;
  // `+ 0` so an even hand is 0, never -0.
  return Math.max(-1, Math.min(1, tilt)) + 0;
}

/** Each tier's chance at this risk and tilt, adding up to 1. Every tier stays possible. */
export function oddsAt(risk: Risk, tilt: number): Record<Tier, number> {
  const weights = TIERS.map((tier) => BASE_ODDS[risk][tier] * Math.exp(TILT_PUSH[tier] * tilt));
  const total = weights.reduce((sum, w) => sum + w, 0);
  return Object.fromEntries(TIERS.map((tier, i) => [tier, weights[i] / total])) as Record<
    Tier,
    number
  >;
}

/** Each tier's chance for this choice, adding up to 1. Every tier stays possible. */
export function oddsFor(stakes: ChoiceStakes, facts: RollFacts): Record<Tier, number> {
  return oddsAt(stakes.risk, tiltOf(stakes, facts));
}

/** An offered choice's stakes, with the closeness to whoever it involves. */
export type OfferedStakes = { stakes: ChoiceStakes; closeness: number | null };

/**
 * The odds a typed reply is rolled on. Their own words carry no marks, and
 * what they typed is never read to find any (it is data, and reading it would
 * let the words pick the odds). So typing is treated as the boldest thing on
 * offer: the risk of the riskiest offered choice, at the lowest tilt any
 * choice of that risk has, and never with the gift. Typing therefore never
 * gives better odds than the riskiest choice they could have picked. With
 * nothing offered that can be read, it is risky with nothing tilting it.
 */
export function typedOdds(
  offered: readonly OfferedStakes[],
  bars: Bars
): { risk: Risk; tilt: number; odds: Record<Tier, number> } {
  const risk =
    [...RISKS].reverse().find((r) => offered.some((o) => o.stakes.risk === r)) ?? 'risky';
  const tilts = offered
    .filter((o) => o.stakes.risk === risk)
    .map((o) => tiltOf({ ...o.stakes, usesGift: false }, { bars, closeness: o.closeness }));
  const tilt = tilts.length ? Math.min(...tilts) : 0;
  return { risk, tilt, odds: oddsAt(risk, tilt) };
}

/** A roll as stored with the choice it was made for. */
export type StoredRoll = {
  tier: Tier;
  /** The seed it was rolled from (an unsigned 32-bit number). */
  seed: number;
  /** The risk the choice was marked with. */
  risk: Risk;
  /** Whether it was the long shot coming off. */
  longShot: boolean;
  /**
   * How far the odds were tilted for it (`tiltOf`, or `typedOdds` for a typed
   * reply). Kept so a roll can be checked against its odds; absent on a roll
   * stored before it was kept. Never sent to the app.
   */
  tilt?: number;
};

const rollSchema = z.object({
  tier: z.enum(TIERS),
  seed: z.number(),
  risk: z.enum(RISKS),
  longShot: z.boolean(),
  tilt: z.number().optional(),
});

/** A stored roll, or null when there is none or it can't be read. */
export function readRoll(value: unknown): StoredRoll | null {
  const parsed = rollSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The two draws every roll makes, in this order: the long shot, then the tier. */
function draw(risk: Risk, tilt: number, seed: number): StoredRoll {
  const odds = oddsAt(risk, tilt);
  const rng = createRng(seed);
  const longShot = rng.next() < LONG_SHOT_CHANCE && risk === 'risky';
  const tier = longShot ? 'great' : rng.weighted(TIERS, (t) => odds[t]);
  return { tier, seed, risk, longShot, tilt };
}

/**
 * Rolls a choice's outcome from a seed. Two draws, always in this order: the
 * long shot (which only a risky choice can win), then the tier from the odds.
 */
export function rollOutcome(stakes: ChoiceStakes, facts: RollFacts, seed: number): StoredRoll {
  return draw(stakes.risk, tiltOf(stakes, facts), seed);
}

/** Rolls a typed reply's outcome from a seed, on `typedOdds`. */
export function rollTyped(offered: readonly OfferedStakes[], bars: Bars, seed: number): StoredRoll {
  const { risk, tilt } = typedOdds(offered, bars);
  return draw(risk, tilt, seed);
}

/** The tier as the app is told it: fine is ordinary, and a disaster is bad. */
export function wireTier(tier: Tier): 'great' | 'ordinary' | 'bad' {
  if (tier === 'great') return 'great';
  return tier === 'fine' ? 'ordinary' : 'bad';
}
