import type { Money } from '../types';

/** What the family has. The biggest mover of where the money bar starts. */
export const MONEY: readonly Money[] = [
  {
    id: 'scraping-by',
    rarity: 'common',
    weight: 2,
    label: 'scraping by: the lights have been cut off before',
    bars: { money: -28, happiness: -3, health: -3 },
  },
  {
    id: 'paycheck-to-paycheck',
    rarity: 'common',
    weight: 4,
    label: 'paycheck to paycheck: fine until the car breaks down',
    bars: { money: -15 },
  },
  {
    id: 'getting-by',
    rarity: 'common',
    weight: 4,
    label: 'getting by: nothing fancy, nothing missing',
    bars: { money: -4 },
  },
  {
    id: 'comfortable',
    rarity: 'common',
    weight: 3,
    label: 'comfortable: a vacation most years and a college fund, in theory',
    bars: { money: 8 },
  },
  {
    id: 'well-off',
    rarity: 'common',
    weight: 1,
    label: 'well off: a big house, a second car, the good cereal',
    bars: { money: 20, health: 2 },
  },
  {
    id: 'feast-or-famine',
    rarity: 'common',
    weight: 2,
    label: 'feast or famine: steak one month and cereal for dinner the next',
    bars: { money: -8, happiness: -2 },
  },
  {
    id: 'every-dollar-counted',
    rarity: 'common',
    weight: 2,
    label: 'careful money: there is enough because someone at home counts every dollar',
    bars: { money: 2 },
  },
  {
    id: 'rich-and-cold',
    rarity: 'rare',
    label: 'rich and cold: everything you could want, in a house nobody talks in',
    bars: { money: 34, happiness: -16 },
  },
  {
    id: 'new-money',
    rarity: 'rare',
    label: 'new money: two years ago your family won big, and it still shows',
    bars: { money: 30, reputation: -5, happiness: 3 },
  },
  {
    id: 'old-name-no-cash',
    rarity: 'rare',
    label: 'an old name and no cash: the big house is real, the money ran out years ago',
    bars: { money: -12, reputation: 14 },
  },
  {
    id: 'lost-it-all',
    rarity: 'rare',
    label: 'used to be rich: it all went last year, and everyone at school knows',
    bars: { money: -22, reputation: -10, happiness: -4 },
  },
  {
    id: 'absurdly-rich',
    rarity: 'legendary',
    label: 'absurdly rich: a staff, a driver, a last name on buildings',
    bars: { money: 42, reputation: 10, happiness: -6 },
  },
  {
    id: 'locked-trust-fund',
    rarity: 'legendary',
    label:
      'a trust fund in your name that nobody can touch until you turn thirty, and a family with nothing until then',
    bars: { money: -10, reputation: 6 },
  },
];
