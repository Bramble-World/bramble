import { describe, expect, it } from 'vitest';
import { SO_FAR_LINE_MAX, SO_FAR_MAX, soFar, soFarLine } from './so-far';

describe('a fact as a line of "so far"', () => {
  it('is the stored fact in the page’s voice: lowercase, no "you", no full stop', () => {
    expect(soFarLine('You dropped out of Tulsa CC.')).toBe('dropped out of tulsa cc');
    expect(soFarLine('  moved in\nwith Jordan  ')).toBe('moved in with jordan');
    expect(soFarLine('your mom knows about the money')).toBe('your mom knows about the money');
    expect(soFarLine('you’re a line cook at the blue door!')).toBe(
      'you’re a line cook at the blue door'
    );
    expect(soFarLine('')).toBeNull();
    expect(soFarLine('  . ')).toBeNull();
    expect(soFarLine('You.')).toBeNull();
  });

  it('is cut at a word when it is long, never mid-word', () => {
    const long = `you ${'took the night job at the cannery '.repeat(5)}`;
    const line = soFarLine(long)!;
    expect(line.length).toBeLessThanOrEqual(SO_FAR_LINE_MAX);
    expect(long.toLowerCase()).toContain(`${line} `);
    expect(line.endsWith('cannery') || !line.endsWith('canner')).toBe(true);
    expect(line).not.toMatch(/\s$/);
    // The same fact is the same line every time.
    expect(soFarLine(long)).toBe(line);
  });
});

describe('a long fact with nowhere to break', () => {
  it('is cut between characters, never through one', () => {
    // 79 letters, then an emoji that straddles the 80th and 81st code units.
    const line = soFarLine(`${'a'.repeat(79)}\u{1F600}${'b'.repeat(20)}`)!;
    expect(line).toBe('a'.repeat(79));
    expect(line.isWellFormed()).toBe(true);
    const flags = soFarLine(`${'a'.repeat(78)}\u{1F1FA}\u{1F1F8}${'b'.repeat(20)}`)!;
    expect(flags.isWellFormed()).toBe(true);
    expect([...flags].length).toBeLessThanOrEqual(SO_FAR_LINE_MAX);
    // A family emoji joined with zero-width joiners is kept whole or left out.
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const joined = soFarLine(`${'a'.repeat(76)}${family}${'b'.repeat(20)}`)!;
    expect(joined === 'a'.repeat(76) || joined === `${'a'.repeat(76)}${family}`).toBe(true);
  });
});

describe('so far', () => {
  const facts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ text: `fact number ${i + 1}`, age: 16 + i }));

  it('is the newest six, oldest first', () => {
    expect(soFar(facts(3), { sealed: [] })).toEqual([
      'fact number 1',
      'fact number 2',
      'fact number 3',
    ]);
    expect(SO_FAR_MAX).toBe(6);
    expect(soFar(facts(9), { sealed: [] })).toEqual(
      [4, 5, 6, 7, 8, 9].map((n) => `fact number ${n}`)
    );
    expect(soFar([], { sealed: [] })).toEqual([]);
  });

  it('leaves out a fact that says the sealed twist, and fills from the ones before it', () => {
    const list = [...facts(6), { text: 'You found out your dad has a second family.', age: 22 }];
    const tells = [/second family/i];
    expect(soFar(list, { sealed: tells })).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => `fact number ${n}`)
    );
    // Once the twist is out there is nothing sealed: it is a fact like any other.
    expect(soFar(list, { sealed: [] }).at(-1)).toBe('found out your dad has a second family');
    // Checked on the stored words too, not only on the line shown.
    const cut = [
      { text: `you ${'went quiet for a while and '.repeat(4)}then the second family`, age: 20 },
    ];
    expect(soFar(cut, { sealed: tells })).toEqual([]);
  });

  it('says a fact once, and skips one with nothing to show', () => {
    const list = [
      { text: 'You moved out.', age: 18 },
      { text: 'you moved out', age: 19 },
      { text: '.', age: 19 },
      { text: 'Took the job', age: 20, fork: true },
    ];
    expect(soFar(list, { sealed: [] })).toEqual(['moved out', 'took the job']);
  });
});
