import type { Ambition } from '../types';

/** What this character wants out of life. The ending judges the life against it (B3). */
export const AMBITIONS: readonly Ambition[] = [
  { id: 'get-out', rarity: 'common', label: 'get out of your hometown and never look back' },
  { id: 'get-rich', rarity: 'common', label: 'end up richer than everyone who looked down on you' },
  { id: 'be-famous', rarity: 'common', label: 'be famous for something you are actually proud of' },
  {
    id: 'keep-family-together',
    rarity: 'common',
    label: 'keep your family together, whatever it costs',
  },
  {
    id: 'first-to-graduate',
    rarity: 'common',
    label: 'be the first in your family to finish college',
  },
  { id: 'name-on-the-door', rarity: 'common', label: 'build something with your name on the door' },
  { id: 'one-great-love', rarity: 'common', label: 'someday, find one great love and keep it' },
  { id: 'best-at-one-thing', rarity: 'common', label: 'be the best in the world at one thing' },
  { id: 'better-parent', rarity: 'common', label: 'be a better parent than the ones you got' },
  { id: 'clear-the-name', rarity: 'common', label: "clear your family's name" },
  { id: 'see-the-world', rarity: 'common', label: 'live in five countries before you turn forty' },
  {
    id: 'run-this-town',
    rarity: 'common',
    needs: { place: ['town'] },
    label: 'run this town someday',
  },
  {
    id: 'never-worry-about-money',
    rarity: 'common',
    label: 'never have to worry about money again',
  },
  { id: 'make-something-lasting', rarity: 'common', label: 'make one thing that outlives you' },
  { id: 'prove-them-wrong', rarity: 'common', label: 'prove one specific person wrong' },
  {
    id: 'quiet-life',
    rarity: 'common',
    label: "a quiet life: a porch, a dog, nobody else's drama",
  },
  { id: 'name-engraved', rarity: 'common', label: 'win something with your name engraved on it' },
  {
    id: 'be-remembered-kindly',
    rarity: 'common',
    label: 'be the person everyone is glad they knew',
  },
];
