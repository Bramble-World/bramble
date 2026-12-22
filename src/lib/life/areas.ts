import { createRng } from './deal/rng';
import { ADULT_AGE } from './guard';

/**
 * What each situation of a life is about (its area): the server's call, so a
 * life isn't all work. Left to itself the writer reached for school and the
 * job nearly every time, and almost never for romance, friends or a bad night
 * (the product owner, 2026-12-22: "what about crushes, drama, fights, stds?").
 *
 * Drawn per situation from weights by the character's age, never the same
 * area twice running, and seeded by the session and the beat, so the same
 * situation written again draws the same area. A situation that is already
 * something else (a fork, a crisis, a death, the stage's forced turning point,
 * the twist's forced reveal, the life's last) keeps its own subject: no area.
 * The area is kept on the beat (`life_marks.area`). Pure.
 */
export const LIFE_AREAS = ['love', 'friends', 'family', 'body', 'money', 'work'] as const;
export type LifeArea = (typeof LIFE_AREAS)[number];

/**
 * How often each area comes up, by the character's age at the situation:
 * the band whose `fromAge` is the highest not above it. Weights, not
 * percentages (each band happens to sum to 100). Tune here.
 */
export const AREA_WEIGHTS: ReadonlyArray<{
  fromAge: number;
  weights: Readonly<Record<LifeArea, number>>;
}> = [
  { fromAge: 16, weights: { love: 25, friends: 25, family: 20, work: 10, body: 10, money: 10 } },
  { fromAge: 18, weights: { love: 25, friends: 20, body: 15, work: 15, money: 15, family: 10 } },
  { fromAge: 35, weights: { family: 25, love: 20, friends: 15, body: 15, work: 15, money: 10 } },
];

/** The weights for a character of this age. */
export function areaWeights(age: number): Readonly<Record<LifeArea, number>> {
  return (AREA_WEIGHTS.findLast((band) => age >= band.fromAge) ?? AREA_WEIGHTS[0]).weights;
}

/** Mixed into the situation's seed, so the area's draw is its own and not the death's. */
const AREA_SALT = 0x5a7e_a12e;

/**
 * Whether a situation keeps its own subject, so no area is drawn for it: a
 * fork, a crisis, a death, the stage's turning point when it must land, the
 * twist when it must come out, or the life's last situation.
 */
export function areaTaken(input: {
  fork: boolean;
  crisis: boolean;
  dies: boolean;
  mustReveal: boolean;
  turning: 'no' | 'may' | 'must';
  final: boolean;
}): boolean {
  return (
    input.fork ||
    input.crisis ||
    input.dies ||
    input.mustReveal ||
    input.turning === 'must' ||
    input.final
  );
}

/**
 * The area of a situation, or null when it keeps its own subject (`taken`).
 * Never `previous` (the area of the last situation that had one).
 */
export function pickArea(input: {
  age: number;
  previous: LifeArea | null;
  taken: boolean;
  /** The situation's seed (`situationSeed`). */
  seed: number;
}): LifeArea | null {
  if (input.taken) return null;
  const weights = areaWeights(input.age);
  const rng = createRng((input.seed ^ AREA_SALT) >>> 0);
  return rng.weighted(
    LIFE_AREAS.filter((area) => area !== input.previous),
    (area) => weights[area]
  );
}

/** What an area covers, as the writer is told, by whether the character is under 18. */
const AREA_WORDS: Record<LifeArea, { minor: string; adult: string }> = {
  love: {
    minor: 'love (crushes, flirting, dating, getting caught, exes)',
    adult: 'love (crushes, dating, hookups, exes, cheating, partners)',
  },
  friends: {
    minor: 'friends (friend drama, fights, gossip, betrayal, parties)',
    adult: 'friends (friend drama, fights, gossip, betrayal, parties)',
  },
  family: {
    minor: 'family (parents, siblings, rules, family secrets)',
    adult: 'family (parents, siblings, kids, in-laws, family fights)',
  },
  body: {
    minor: 'body (parties, sneaking a drink, getting hurt, a health scare)',
    adult: 'body (partying, drinking, hangovers, health scares, STD scares, pregnancy scares)',
  },
  money: {
    minor: 'money (a first job, wanting what you cannot afford, owing someone)',
    adult: 'money (rent, debt, splurges, owing people, a windfall)',
  },
  work: {
    minor: 'school (teachers, grades, getting in trouble, getting in)',
    adult: 'work (bosses, coworkers, quitting, getting fired, office drama)',
  },
};

/** The area in words for the writer: "love (crushes, dating, …)". */
export function areaWords(area: LifeArea, age: number): string {
  const words = AREA_WORDS[area];
  return age < ADULT_AGE ? words.minor : words.adult;
}
