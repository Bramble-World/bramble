import { describe, expect, it } from 'vitest';
import { failureCode, firstName, names, unmetNames, withoutUnmet } from './shown';

describe('names', () => {
  it('matches a first name as a whole word, in any case', () => {
    expect(names('you lied to jordan about the party', 'Jordan')).toBe(true);
    expect(names("Jordan's secret is out", 'Jordan')).toBe(true);
    expect(names('JORDAN knows', 'Jordan')).toBe(true);
    expect(names('you told jordana everything', 'Jordan')).toBe(false);
    expect(names('anything', '')).toBe(false);
  });

  it('reads accented names and symbols in names safely', () => {
    expect(names('you saw zoë there', 'Zoë')).toBe(true);
    expect(names('you saw zoëy there', 'Zoë')).toBe(false);
    expect(names('a (b) c', '(b)')).toBe(true);
  });
});

describe('unmetNames', () => {
  const everyone = [
    { name: 'Blossom', isSelf: true },
    { name: 'Maya Lin', isSelf: false },
    { name: 'Jordan', isSelf: false },
    { name: 'Maya Ortiz', isSelf: false },
  ];

  it('is everyone not yet met, by first name, never the reader', () => {
    expect(unmetNames(everyone, [{ name: 'Blossom' }])).toEqual(['Maya', 'Jordan']);
    expect(unmetNames(everyone, [{ name: 'Jordan' }])).toEqual(['Maya']);
  });

  it('leaves out a first name a met person shares: it cannot be told apart', () => {
    expect(unmetNames(everyone, [{ name: 'Maya Lin' }, { name: 'Jordan' }])).toEqual([]);
  });

  it('takes the first word as the first name', () => {
    expect(firstName('  Maya   Lin ')).toBe('Maya');
  });
});

describe('withoutUnmet', () => {
  const words = {
    line: 'still a bit hurt about the party',
    memory: 'you covered for jordan with her mom',
    facts: ['you read her texts', 'you know jordan is moving'],
  };

  it('drops only what names someone unmet, and keeps the rest', () => {
    expect(withoutUnmet(words, ['Jordan'])).toEqual({
      line: 'still a bit hurt about the party',
      memory: null,
      facts: ['you read her texts'],
    });
  });

  it('keeps everything when nobody is unmet', () => {
    expect(withoutUnmet(words, [])).toBe(words);
  });
});

describe('failureCode', () => {
  it("reads the code, or the wrapped Postgres error's, never the message", () => {
    expect(failureCode(Object.assign(new Error('Maya'), { code: 'TEST' }))).toBe('TEST');
    expect(failureCode(new Error('Maya', { cause: { code: '40P01' } }))).toBe('40P01');
    expect(failureCode(new Error('Maya'))).toBe('unknown');
    expect(failureCode(null)).toBe('unknown');
    expect(failureCode('boom')).toBe('unknown');
  });
});

describe('someone known only by their role', () => {
  it('has the whole role as their first name, never its first word', () => {
    expect(firstName('a guy from class')).toBe('a guy from class');
    expect(firstName('your ex')).toBe('your ex');
    expect(firstName('Maya Lee')).toBe('Maya');
  });

  it('is unmet by the whole role, and never matches someone met by its first word', () => {
    expect(
      unmetNames(
        [
          { name: 'a guy from class', isSelf: false },
          { name: 'Maya', isSelf: false },
        ],
        [{ name: 'Maya' }]
      )
    ).toEqual(['a guy from class']);
  });
});
