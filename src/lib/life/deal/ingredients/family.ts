import type { Family } from '../types';

/**
 * Who's at home. Each puts one or two of the family in the starting cast (the
 * adults who raise you first; a sibling the label mentions may only be in the
 * writing). A best friend, two classmates and a rival are added to every life
 * (`draw.ts`), so a cast is five or six people.
 */
export const FAMILY: readonly Family[] = [
  {
    id: 'two-parents-little-brother',
    rarity: 'common',
    label: 'two parents who still like each other, and a little brother',
    detail: 'two parents who still like each other, and a little brother who tells on you',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { happiness: 6 },
  },
  {
    id: 'single-mom-two-jobs',
    money: ['poor', 'modest', 'fallen'],
    rarity: 'common',
    label: 'your mom works two jobs; your older sister half raised you',
    detail: 'a single mom working two jobs, and an older sister who half raised you',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'older sister', gender: 'female', age: 'peer' },
    ],
    bars: { money: -8, happiness: 2 },
  },
  {
    id: 'single-dad',
    rarity: 'common',
    label: 'a single dad doing his best, and a little sister',
    detail: 'a single dad doing his best, and a little sister who copies everything you do',
    cast: [
      { relationship: 'dad', gender: 'male', age: 'adult' },
      { relationship: 'little sister', gender: 'female', age: 'peer' },
    ],
    bars: { money: -4 },
  },
  {
    id: 'raised-by-grandma',
    money: ['poor', 'modest', 'comfortable', 'fallen'],
    rarity: 'common',
    label: 'raised by your grandma, with a brother who comes and goes',
    detail: 'raised by your grandma, with an older brother who comes and goes',
    cast: [
      { relationship: 'grandma', gender: 'female', age: 'elder' },
      { relationship: 'older brother', gender: 'male', age: 'peer' },
    ],
    bars: { money: -6, reputation: 2 },
  },
  {
    id: 'blended',
    rarity: 'common',
    label: 'your mom, her new husband, and a stepsister your age',
    detail: 'your mom, her new husband, and a stepsister your age who did not ask for this either',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'stepdad', gender: 'male', age: 'adult' },
    ],
    bars: { happiness: -5 },
  },
  {
    id: 'two-moms',
    rarity: 'common',
    label: 'two moms who run the house like a small, loving government',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'mama', gender: 'female', age: 'adult' },
    ],
    bars: { happiness: 5 },
  },
  {
    id: 'two-dads',
    rarity: 'common',
    label: 'two dads, one strict, one a pushover, and a little brother',
    detail:
      'two dads, one strict and one a pushover, and a little brother who plays them off each other',
    cast: [
      { relationship: 'dad', gender: 'male', age: 'adult' },
      { relationship: 'pop', gender: 'male', age: 'adult' },
    ],
    bars: { happiness: 4 },
  },
  {
    id: 'divorced-two-houses',
    rarity: 'common',
    label: 'divorced parents, two houses, one duffel bag',
    detail: 'divorced parents, two houses, and a duffel bag that is always in the wrong one',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { happiness: -6 },
  },
  {
    id: 'five-kids',
    rarity: 'common',
    label: 'the middle of five kids in a very loud house',
    detail: 'the middle of five kids in a house where nobody has ever finished a sentence',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { money: -6, happiness: 4 },
  },
  {
    id: 'strict-only-child',
    rarity: 'common',
    label: 'the only child of two strict parents with a plan for you',
    detail: 'the only child of two strict parents with a plan for your whole life',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { happiness: -6, reputation: 4 },
  },
  {
    id: 'military-family',
    newcomer: true,
    rarity: 'common',
    label: 'a military family: six schools in ten years',
    detail: 'a military family: six schools in ten years, and this is supposedly the last move',
    cast: [
      { relationship: 'dad', gender: 'male', age: 'adult' },
      { relationship: 'mom', gender: 'female', age: 'adult' },
    ],
    bars: { reputation: -4, health: 4 },
  },
  {
    id: 'dad-remarried',
    rarity: 'common',
    label: 'your dad, his new wife, and a baby half brother',
    detail: 'your dad, his new wife, and a baby half brother who has taken over the house',
    cast: [
      { relationship: 'dad', gender: 'male', age: 'adult' },
      { relationship: 'stepmom', gender: 'female', age: 'adult' },
    ],
    bars: { happiness: -5, money: 3 },
  },
  {
    id: 'pastors-kid',
    rarity: 'common',
    label: "the pastor's kid, with the whole congregation watching",
    detail:
      "the pastor's kid: your dad preaches on Sunday and the whole congregation watches you all week",
    cast: [
      { relationship: 'dad', gender: 'male', age: 'adult' },
      { relationship: 'mom', gender: 'female', age: 'adult' },
    ],
    bars: { reputation: 8, happiness: -3 },
  },
  {
    id: 'aunt-and-uncle',
    newcomer: true,
    rarity: 'common',
    label: 'with your aunt and uncle "for now", in your cousin\'s room',
    detail: 'living with your aunt and uncle "for now", sharing a room with your cousin',
    cast: [
      { relationship: 'aunt', gender: 'female', age: 'adult' },
      { relationship: 'uncle', gender: 'male', age: 'adult' },
    ],
    bars: { happiness: -4 },
  },
  {
    id: 'foster-home',
    money: ['poor', 'modest'],
    newcomer: true,
    rarity: 'rare',
    label: 'your fourth foster home, and the first one that might stick',
    cast: [
      { relationship: 'foster mom', gender: 'female', age: 'adult' },
      { relationship: 'foster brother', gender: 'male', age: 'peer' },
    ],
    bars: { happiness: -8, money: -6 },
  },
  {
    id: 'raised-by-sister',
    money: ['poor', 'modest'],
    rarity: 'rare',
    label: 'raised by your older sister, who got custody at nineteen',
    detail: 'raised by your older sister, who was nineteen when she got custody of you',
    // Nineteen when she took you in, years ago: in her late twenties now.
    cast: [{ relationship: 'older sister', gender: 'female', age: 'adult', yearsOlder: 13 }],
    bars: { money: -10, happiness: 3 },
  },
  {
    id: 'funeral-home',
    rarity: 'rare',
    label: 'your family runs a funeral home, and you live upstairs',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { reputation: -6, money: 4 },
  },
  {
    id: 'off-grid',
    money: ['poor', 'modest'],
    newcomer: true,
    rarity: 'rare',
    label: 'raised off the grid by parents who trust nobody',
    detail:
      'raised off the grid by parents who do not trust banks, schools or the mail, until this year',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { health: 8, reputation: -8, money: -6 },
  },
  {
    id: 'famous-mom',
    money: ['comfortable', 'rich'],
    rarity: 'legendary',
    label: 'your mom hosts a daytime TV show half the country watches',
    detail:
      'your mom hosts a daytime TV show half the country watches, and you have been in the audience since you were three',
    cast: [
      { relationship: 'mom', gender: 'female', age: 'adult' },
      { relationship: 'dad', gender: 'male', age: 'adult' },
    ],
    bars: { reputation: 18, money: 12, happiness: -6 },
  },
  {
    id: 'circus-family',
    money: ['poor', 'modest', 'comfortable', 'fallen'],
    newcomer: true,
    rarity: 'legendary',
    label: 'fourth generation of a travelling circus family',
    detail:
      'fourth generation of a travelling circus family that just parked the trailers for good',
    cast: [
      { relationship: 'dad', gender: 'male', age: 'adult' },
      { relationship: 'grandma', gender: 'female', age: 'elder' },
    ],
    bars: { health: 10, reputation: -4, money: -4 },
  },
];
