import { describe, expect, it } from 'vitest';
import type { StoryTemplate } from '@/lib/pool/template';
import {
  breakerTripped,
  fitScore,
  matchByName,
  mentions,
  problemsWith,
  recastRetryDelayMs,
  withExactNames,
  type CastPerson,
} from './recast';

const member = (
  name: string,
  relationshipType: string,
  pronouns: 'he' | 'she' | 'they' = 'she'
) => ({
  name,
  pronouns,
  relationshipType,
  role: 'supporting' as const,
  description: `${name} is around.`,
  want: 'to be heard',
  avoids: 'saying it first',
  voiceTone: null,
  closeness: null,
  tension: null,
});

const source: StoryTemplate = {
  title: 'the spare key',
  hook: 'a spare key, and a friend who kept it.',
  openingLines: ['priya still has your key.', 'she never gave it back.', 'tonight she uses it.'],
  setting: 'A flat in Leeds, late autumn.',
  tone: 'wry',
  self: { description: 'You, tired.', want: 'sleep', avoids: 'conflict' },
  cast: [member('Priya', 'your best friend'), member('Tom', 'your landlord', 'he')],
  opening: [
    {
      title: 'The key',
      description: 'Priya kept your spare key after the move.',
      engagementScore: 5,
    },
    { title: 'Tonight', description: 'Priya lets herself in at midnight.', engagementScore: 7 },
  ],
  background: ['Tom has been asking about noise.'],
};

const nessa: CastPerson = {
  personId: 'p-nessa',
  name: 'Nessa',
  pronouns: 'she',
  relationshipType: 'best friend',
  tier: 'main',
};
const ivo: CastPerson = {
  personId: 'p-ivo',
  name: 'Ivo',
  pronouns: 'he',
  relationshipType: 'your ex',
  tier: 'main',
};

/** The source with Priya recast as Nessa, everywhere. */
const recastAsNessa: StoryTemplate = JSON.parse(
  JSON.stringify(source).replaceAll('Priya', 'Nessa').replaceAll('priya', 'nessa')
);

describe('recastRetryDelayMs', () => {
  it('waits 15 s, then a minute, then five', () => {
    expect([1, 2, 3, 4, 5].map(recastRetryDelayMs)).toEqual([
      15_000, 60_000, 300_000, 300_000, 300_000,
    ]);
  });
});

describe('breakerTripped', () => {
  it('opens when more than half of enough attempts failed', () => {
    expect(breakerTripped(4, 6)).toBe(true);
    expect(breakerTripped(5, 5)).toBe(false);
    expect(breakerTripped(0, 9)).toBe(false);
    expect(breakerTripped(20, 2)).toBe(false);
  });
});

describe('fitScore', () => {
  it("counts the main cast's kinds a template has a role for, once each", () => {
    expect(fitScore(source, [nessa])).toBe(1);
    expect(fitScore(source, [nessa, ivo])).toBe(1);
    expect(fitScore(source, [ivo])).toBe(0);
    expect(
      fitScore({ cast: [member('A', 'your ex'), member('B', 'best friend')] }, [nessa, ivo])
    ).toBe(2);
  });
});

describe('matchByName', () => {
  it('reuses someone with the same first name and no clash of relationship', () => {
    expect(
      matchByName([member('Nessa', 'your best friend'), member('Jo', 'a coworker')], [nessa])
    ).toEqual(['p-nessa', null]);
    expect(matchByName([member('nessa', 'someone from work')], [nessa])).toEqual(['p-nessa']);
  });

  it('never matches a plainly different relationship, or one person twice', () => {
    expect(matchByName([member('Nessa', 'your sister')], [nessa])).toEqual([null]);
    expect(matchByName([member('Nessa', 'friend'), member('Nessa', 'friend')], [nessa])).toEqual([
      'p-nessa',
      null,
    ]);
  });

  it('prefers the main cast among namesakes', () => {
    const extraNessa: CastPerson = { ...nessa, personId: 'p-other', tier: 'extra' };
    expect(matchByName([member('Nessa', 'friend')], [extraNessa, nessa])).toEqual(['p-nessa']);
  });
});

describe('mentions', () => {
  it('finds a whole word in any case, and nothing inside another word', () => {
    expect(mentions('nessa let herself in', 'Nessa')).toBe(true);
    expect(mentions('Vanessa called', 'Nessa')).toBe(false);
    expect(mentions('Zoë said so', 'Zoë')).toBe(true);
  });
});

describe('problemsWith', () => {
  it('accepts a clean recast', () => {
    expect(problemsWith(source, recastAsNessa, ['p-nessa', null], [nessa])).toEqual([]);
  });

  it('finds the original name left behind', () => {
    const leftover = structuredClone(recastAsNessa);
    leftover.background = ['Priya used to live here.'];
    expect(problemsWith(source, leftover, ['p-nessa', null], [nessa]).join(' ')).toMatch(
      /remove every "Priya"/
    );
  });

  it('finds a missing name, wrong pronouns, a renamed bystander and a double booking', () => {
    const wrong = structuredClone(source);
    wrong.cast[0] = { ...wrong.cast[0], name: 'Nessa', pronouns: 'he' };
    wrong.cast[1] = { ...wrong.cast[1], name: 'Tim' };
    const problems = problemsWith(source, wrong, ['p-nessa', null], [nessa]).join(' | ');
    expect(problems).toMatch(/pronouns are she/);
    expect(problems).toMatch(/must be named in the story/);
    expect(problems).toMatch(/keep the name Tom/);
    expect(problemsWith(source, recastAsNessa, ['p-nessa', 'p-nessa'], [nessa]).join(' ')).toMatch(
      /more than one role/
    );
  });

  it("never lets a fixed role go, nor anyone not in the player's people", () => {
    expect(problemsWith(source, recastAsNessa, ['p-nessa', null], [nessa], [0]).join(' ')).toMatch(
      /can't be recast/
    );
    expect(problemsWith(source, recastAsNessa, ['p-stranger', null], [nessa]).join(' ')).toMatch(
      /isn't in/
    );
  });

  it('asks for the same roles in the same order', () => {
    const short = { ...recastAsNessa, cast: recastAsNessa.cast.slice(0, 1) };
    expect(problemsWith(source, short, ['p-nessa'], [nessa])).toHaveLength(1);
  });

  it('leaves a role word like "Mom" alone when the role is recast', () => {
    const withMom = structuredClone(source);
    withMom.cast[1] = { ...member('Mom', 'your mom'), role: 'supporting' };
    withMom.background = ['Mom calls every Sunday.'];
    const linda: CastPerson = {
      ...nessa,
      personId: 'p-linda',
      name: 'Linda',
      relationshipType: 'your mom',
    };
    const recast = structuredClone(withMom);
    recast.cast[1] = { ...recast.cast[1], name: 'Linda' };
    recast.background = ['Linda (your mom) calls every Sunday.'];
    expect(problemsWith(withMom, recast, [null, 'p-linda'], [linda])).toEqual([]);
  });

  it('lets a namesake keep the name', () => {
    const maya: CastPerson = { ...nessa, personId: 'p-priya', name: 'Priya' };
    expect(problemsWith(source, source, ['p-priya', null], [maya])).toEqual([]);
  });
});

describe('withExactNames', () => {
  it("writes the person's own name and pronouns into their role", () => {
    const lower = structuredClone(recastAsNessa);
    lower.cast[0].name = 'nessa';
    lower.cast[0].pronouns = 'they';
    const exact = withExactNames(lower, ['p-nessa', null], [nessa]);
    expect(exact.cast[0]).toMatchObject({ name: 'Nessa', pronouns: 'she' });
    expect(exact.cast[1].name).toBe('Tom');
  });
});
