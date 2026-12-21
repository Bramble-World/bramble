import type { Gift } from '../types';

/** The one thing this character is unusually good at. It tilts the odds of later choices (B2). */
export const GIFTS: readonly Gift[] = [
  {
    id: 'charm',
    rarity: 'common',
    label: 'charm: people say yes to you before they know why',
    bars: { reputation: 6 },
  },
  {
    id: 'brains',
    rarity: 'common',
    label: 'brains: school is easy, and you are bored most of the time',
  },
  {
    id: 'athlete',
    rarity: 'common',
    label: 'an athlete: your body just does what you ask it to',
    bars: { health: 10 },
  },
  {
    id: 'voice',
    rarity: 'common',
    label: 'a voice: when you sing, rooms go quiet',
    bars: { reputation: 3 },
  },
  { id: 'hands', rarity: 'common', label: 'good hands: you can fix or build almost anything' },
  { id: 'nerve', rarity: 'common', label: 'nerve: you stay calm when everyone else panics' },
  {
    id: 'funny',
    rarity: 'common',
    label: 'funny: you can make anyone laugh, even when you should not',
    bars: { happiness: 5, reputation: 3 },
  },
  {
    id: 'hustle',
    rarity: 'common',
    label: 'hustle: you could sell water to a fish',
    bars: { money: 4 },
  },
  {
    id: 'reads-people',
    rarity: 'common',
    label: 'you read people: you usually know when someone is lying',
  },
  {
    id: 'memory',
    rarity: 'common',
    label: 'a memory like a vault: you never forget a face or a promise',
  },
  { id: 'artist', rarity: 'common', label: 'an eye: you can draw anything you can see' },
  {
    id: 'cook',
    rarity: 'common',
    label: 'a cook: you can make a meal people talk about out of nothing',
    bars: { health: 3 },
  },
  {
    id: 'iron-constitution',
    rarity: 'rare',
    label: 'you never get sick, and you heal faster than seems fair',
    bars: { health: 18 },
  },
  {
    id: 'lucky',
    rarity: 'rare',
    label: 'lucky: things land your way more often than they should',
    bars: { happiness: 5 },
  },
  {
    id: 'invisible',
    rarity: 'rare',
    label: 'easy to overlook: people say too much in front of you',
    detail: 'easy to overlook: people say things in front of you they should not',
    bars: { reputation: -5 },
  },
  {
    id: 'prodigy',
    rarity: 'legendary',
    label: 'a prodigy: at one thing, already among the best alive',
    detail: 'a prodigy: at one thing, you are already among the best alive',
    bars: { reputation: 10, happiness: -3 },
  },
  {
    id: 'unreadable',
    rarity: 'legendary',
    label: 'unreadable: nobody can tell what you are thinking',
    detail: 'unreadable: nobody has ever been able to tell what you are thinking',
    bars: { reputation: 4 },
  },
];
