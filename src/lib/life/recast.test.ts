import { describe, expect, it } from 'vitest';
import type { StoryTemplate } from '@/lib/pool/template';
import {
  breakerTripped,
  fitScore,
  matchByName,
  mentions,
  mentionsName,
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
  it('reuses someone only on a sure match: first name, relationship, pronouns', () => {
    expect(
      matchByName([member('Nessa', 'your best friend'), member('Jo', 'a coworker')], [nessa])
    ).toEqual(['p-nessa', null]);
    expect(matchByName([member('nessa', 'best friend since school')], [nessa])).toEqual([
      'p-nessa',
    ]);
  });

  it('never merges on a different or unknown relationship', () => {
    expect(matchByName([member('Nessa', 'your sister')], [nessa])).toEqual([null]);
    expect(matchByName([member('Nessa', 'your friend')], [nessa])).toEqual([null]);
    expect(matchByName([member('Nessa', 'someone from work')], [nessa])).toEqual([null]);
  });

  it('never merges on different pronouns or a different surname', () => {
    expect(matchByName([member('Nessa', 'your best friend', 'he')], [nessa])).toEqual([null]);
    const surnamed: CastPerson = { ...nessa, name: 'Nessa Okafor' };
    expect(matchByName([member('Nessa Adeyemi', 'your best friend')], [surnamed])).toEqual([null]);
    expect(matchByName([member('Nessa Okafor', 'your best friend')], [surnamed])).toEqual([
      'p-nessa',
    ]);
    expect(matchByName([member('Nessa', 'your best friend')], [surnamed])).toEqual(['p-nessa']);
  });

  it('matches one person once, and prefers the main cast among namesakes', () => {
    expect(
      matchByName([member('Nessa', 'best friend'), member('Nessa', 'best friend')], [nessa])
    ).toEqual(['p-nessa', null]);
    const extraNessa: CastPerson = { ...nessa, personId: 'p-other', tier: 'extra' };
    expect(matchByName([member('Nessa', 'best friend')], [extraNessa, nessa])).toEqual(['p-nessa']);
  });

  it("reads a boyfriend as a partner, not a friend, and a friend's brother as nobody", () => {
    const sam: CastPerson = {
      ...nessa,
      personId: 'p-sam',
      name: 'Sam',
      pronouns: 'he',
      relationshipType: 'your boyfriend',
    };
    expect(matchByName([member('Sam', 'your friend', 'he')], [sam])).toEqual([null]);
    expect(matchByName([member('Sam', 'your partner', 'he')], [sam])).toEqual(['p-sam']);
    const brother: CastPerson = { ...sam, relationshipType: "your best friend's brother" };
    expect(matchByName([member('Sam', 'your brother', 'he')], [brother])).toEqual([null]);
  });
});

describe('mentions', () => {
  it('finds a whole word in any case, and nothing inside another word', () => {
    expect(mentions('nessa let herself in', 'Nessa')).toBe(true);
    expect(mentions('Vanessa called', 'Nessa')).toBe(false);
    expect(mentions('Zoë said so', 'Zoë')).toBe(true);
  });
});

describe('mentionsName', () => {
  it('matches a capitalised name only as a name', () => {
    expect(mentionsName('Will said so.', 'Will')).toBe(true);
    expect(mentionsName('You will see.', 'Will')).toBe(false);
    expect(mentionsName('will is here', 'will')).toBe(true);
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

  it('lets a name that is an ordinary word stay ordinary', () => {
    const withWill = structuredClone(source);
    withWill.cast[1] = { ...member('Will', 'your landlord', 'he') };
    withWill.background = ['Will has been asking about noise. You will have to answer.'];
    const recast = structuredClone(withWill);
    recast.cast[1] = { ...member('Ivo', 'your landlord', 'he') };
    recast.background = ['Ivo has been asking about noise. You will have to answer.'];
    const landlordIvo: CastPerson = { ...ivo, relationshipType: 'your landlord' };
    expect(problemsWith(withWill, recast, [null, 'p-ivo'], [landlordIvo])).toEqual([]);
  });

  it('catches a word of a replaced full name left behind', () => {
    const full = structuredClone(source);
    full.cast[0] = { ...full.cast[0], name: 'Priya Shah' };
    full.background = ['The Shah family owns the flat.'];
    const recast = structuredClone(recastAsNessa);
    recast.background = ['The Shah family owns the flat.'];
    expect(problemsWith(full, recast, ['p-nessa', null], [nessa]).join(' ')).toMatch(
      /remove every "Shah"/
    );
  });

  it('turns down a recast person who shares a first name with a role that stays', () => {
    const tomSource = structuredClone(source);
    const recast = structuredClone(source);
    recast.cast[0] = { ...recast.cast[0], name: 'Tom' };
    const tom: CastPerson = { ...nessa, personId: 'p-tom', name: 'Tom', pronouns: 'she' };
    expect(problemsWith(tomSource, recast, ['p-tom', null], [tom]).join(' ')).toMatch(
      /shares a first name with Tom/
    );
  });

  it('never reads a capitalised word in a texting sample as a name', () => {
    const texting = {
      case: 'normal capitals' as const,
      punctuation: 'periods',
      shape: 'one text at a time' as const,
      length: 'a sentence or two' as const,
      abbreviations: 'never' as const,
      emoji: [],
      emojiHowOften: 'never' as const,
      words: [],
      slang: [],
      feelings: 'over-explains',
      samples: ['Will do. Ivo can wait.', 'Priya? Call me.'],
    };
    const recast = structuredClone(recastAsNessa);
    recast.cast = recast.cast.map((m) => ({ ...m, texting }));
    expect(problemsWith(source, recast, ['p-nessa', null], [nessa, ivo])).toEqual([]);
  });

  it("keeps out the player's people who weren't given a role", () => {
    const leak = structuredClone(recastAsNessa);
    leak.background = ['Ivo would have hated this.'];
    expect(problemsWith(source, leak, ['p-nessa', null], [nessa, ivo]).join(' ')).toMatch(
      /Ivo has no role/
    );
  });

  it('finds a lowercase name left in the hook or the opening lines', () => {
    const full = structuredClone(source);
    full.cast[0] = { ...full.cast[0], name: 'Priya Shah' };
    const remnant = structuredClone(recastAsNessa);
    remnant.openingLines = ['nessa still has your key.', 'shah never gave it back.', 'tonight.'];
    expect(problemsWith(full, remnant, ['p-nessa', null], [nessa]).join(' ')).toMatch(
      /remove every "Shah"/
    );

    const uncast = structuredClone(recastAsNessa);
    uncast.hook = 'a spare key, and ivo asking why.';
    expect(problemsWith(source, uncast, ['p-nessa', null], [nessa, ivo]).join(' ')).toMatch(
      /Ivo has no role/
    );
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

describe('matchByName with someone known only by their role', () => {
  const unnamedEx: CastPerson = {
    personId: 'p-unnamed-ex',
    name: 'your ex',
    pronouns: 'he',
    relationshipType: 'your ex',
    tier: 'main',
  };

  it('never matches two of them on the role alone: two "your ex" are two people', () => {
    expect(matchByName([member('your ex', 'your ex', 'he')], [unnamedEx])).toEqual([null]);
  });

  it('never matches a named person to one, nor one to a named person', () => {
    expect(matchByName([member('Ivo', 'your ex', 'he')], [unnamedEx, ivo])).toEqual(['p-ivo']);
    expect(matchByName([member('your ex', 'your ex', 'he')], [ivo])).toEqual([null]);
  });
});
