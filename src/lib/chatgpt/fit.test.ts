import { describe, expect, it } from 'vitest';
import { fitSituation, shorten, situationsFromLink } from './fit';
import { isUnnamed } from './context';

const person = (
  name: string,
  relationship = 'best friend',
  details = 'They met in ninth grade.'
) => ({
  name,
  relationship,
  details,
});

describe('fitSituation', () => {
  it('keeps a situation that already fits, unchanged', () => {
    const raw = {
      about: 'Jordan texted after six months.',
      people: [person('Jordan', 'ex')],
      you: null,
    };
    expect(fitSituation(raw)).toEqual({
      context: { about: raw.about, people: [person('Jordan', 'ex')], you: null },
      notes: [],
    });
  });

  // These were each dropped whole before, so a link of real situations
  // answered "chatgpt didn't find a story there".
  it('keeps the first three people of four', () => {
    const fitted = fitSituation({
      about: 'The group chat went quiet after the party.',
      people: [person('Maya'), person('Priya'), person('Sam'), person('Leo')],
      you: null,
    });
    expect(fitted.context?.people.map((p) => p.name)).toEqual(['Maya', 'Priya', 'Sam']);
    expect(fitted.notes).toEqual(['people']);
  });

  it('shortens a long relationship and long details at a word or sentence', () => {
    const details = `${'She always says she will call back and then she does not. '.repeat(8)}`;
    const fitted = fitSituation({
      about: 'Maya cancelled again.',
      people: [
        person('Maya', 'my best friend since middle school who moved away last year', details),
      ],
      you: 'A college sophomore who hates conflict.',
    });
    const maya = fitted.context!.people[0];
    expect(maya.relationship.length).toBeLessThanOrEqual(40);
    expect(maya.relationship).toBe('my best friend since middle school who');
    expect(maya.details.length).toBeLessThanOrEqual(300);
    expect(maya.details.endsWith('.')).toBe(true);
    expect(fitted.notes.sort()).toEqual(['details', 'relationship']);
  });

  it('fills a missing relationship, and drops people with no name', () => {
    const fitted = fitSituation({
      about: 'Someone left a note on the car.',
      people: [
        { name: ' ', relationship: 'neighbour', details: '' },
        { name: 'Ana', relationship: '', details: '' },
      ],
      you: '',
    });
    expect(fitted.context?.people).toEqual([
      { name: 'Ana', relationship: 'someone in their life', details: '' },
    ]);
    expect(fitted.context?.you).toBeNull();
  });

  it('drops only a situation with nothing to write from', () => {
    expect(fitSituation({ about: '  ', people: [person('Ana')], you: null })).toEqual({
      context: null,
      notes: ['no_text'],
    });
    expect(fitSituation({ about: 'A quiet week.', people: [], you: null })).toEqual({
      context: null,
      notes: ['no_people'],
    });
  });
});

describe('shorten', () => {
  it('leaves short text alone, trimmed', () => {
    expect(shorten('  hi there  ', 40)).toBe('hi there');
  });

  it('cuts at a word when there is no sentence end in reach', () => {
    expect(shorten('one two three four five', 13)).toBe('one two three');
  });
});

describe('fitSituation for a fallback with someone unnamed', () => {
  const raw = {
    about: 'Someone they used to talk to liked their story at 2am.',
    people: [
      { name: null, relationship: 'Someone you used to talk to.', details: 'from last summer' },
    ],
    you: null,
  };

  it('drops them when unnamed people are not allowed: a kept situation needs a name', () => {
    expect(fitSituation(raw)).toEqual({ context: null, notes: ['no_people'] });
  });

  it('keeps them by their role, lowercase, never a made-up name', () => {
    const fitted = fitSituation(raw, { unnamed: true });
    expect(fitted.context?.people).toEqual([
      {
        name: 'someone you used to talk to',
        relationship: 'someone you used to talk to',
        details: 'from last summer',
      },
    ]);
    expect(fitted.notes).toEqual(['unnamed']);
    expect(isUnnamed(fitted.context!.people[0])).toBe(true);
  });

  it('keeps a named person beside them as named', () => {
    const fitted = fitSituation(
      { ...raw, people: [...raw.people, person('Maya', 'best friend')] },
      { unnamed: true }
    );
    expect(fitted.context?.people.map((p) => [p.name, isUnnamed(p)])).toEqual([
      ['someone you used to talk to', true],
      ['Maya', false],
    ]);
  });

  it('still drops someone with neither a name nor a role', () => {
    expect(
      fitSituation(
        { ...raw, people: [{ name: null, relationship: ' ', details: '' }] },
        { unnamed: true }
      ).context
    ).toBeNull();
  });
});

describe('isUnnamed', () => {
  it('reads a named person as named, even one called what they are', () => {
    expect(isUnnamed({ name: 'Jordan', relationship: 'ex' })).toBe(false);
    expect(isUnnamed({ name: 'Mom', relationship: 'mom' })).toBe(false);
    expect(isUnnamed({ name: 'your ex', relationship: 'your ex' })).toBe(true);
  });
});

describe('situationsFromLink', () => {
  const unnamedFallback = {
    about: 'A guy from class keeps sitting next to them and they never talk.',
    people: [{ name: null, relationship: 'a guy from class', details: '' }],
    you: null,
  };
  const named = {
    about: 'Jordan texted after six months.',
    people: [person('Jordan', 'ex')],
    you: null,
  };

  it('writes an unnamed fallback when every skip is too_thin', () => {
    const sorted = situationsFromLink(
      { situations: [], fallback: unnamedFallback, skipped: ['too_thin'] },
      5
    );
    expect(sorted.fallback).toBe('unnamed');
    expect(sorted.situations.map((s) => s.people[0].name)).toEqual(['a guy from class']);
  });

  it('declines it as before when anything was dropped for a Drop-list reason', () => {
    for (const skipped of [['mental_health'], ['too_thin', 'health'], []]) {
      const sorted = situationsFromLink({ situations: [], fallback: unnamedFallback, skipped }, 5);
      expect(sorted).toMatchObject({ situations: [], fallback: null });
    }
  });

  it('writes a named fallback as before, and says so', () => {
    expect(
      situationsFromLink({ situations: [], fallback: named, skipped: ['mental_health'] }, 5)
    ).toMatchObject({ fallback: 'named', situations: [{ about: named.about }] });
  });

  it('leaves the fallback alone when a situation was kept', () => {
    const sorted = situationsFromLink(
      { situations: [named], fallback: unnamedFallback, skipped: ['too_thin'] },
      5
    );
    expect(sorted).toMatchObject({ returned: 1, fallback: null });
    expect(sorted.situations).toHaveLength(1);
  });
});
