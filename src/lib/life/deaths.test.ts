import { describe, expect, it } from 'vitest';
import {
  DEATH_MIN_AGE,
  bornYear,
  deathChance,
  deathDue,
  situationTaken,
  diedWhen,
  maxDeathsInStage,
  mayDie,
  situationSeed,
  type MortalCastMember,
} from './deaths';

const member = (over: Partial<MortalCastMember> & { characterId: string }): MortalCastMember => ({
  kind: 'family',
  bornAtAge: -28,
  diedAtAge: null,
  ...over,
});

/** How many of `runs` seeds make someone die. */
function deaths(input: Omit<Parameters<typeof deathDue>[0], 'seed'>, runs = 400): number {
  let n = 0;
  for (let seed = 1; seed <= runs; seed++) if (deathDue({ ...input, seed })) n += 1;
  return n;
}

describe('who may die', () => {
  it('is nobody under 50, and likelier the older they are', () => {
    expect(deathChance(DEATH_MIN_AGE - 1)).toBe(0);
    expect(deathChance(60)).toBeGreaterThan(0);
    expect(deathChance(80)).toBeGreaterThan(deathChance(60));
    expect(deathChance(99)).toBeGreaterThan(deathChance(80));
    expect(deathChance(105)).toBe(1);
  });

  it('is never someone whose age is not known, or who has already died', () => {
    expect(mayDie(member({ characterId: 'a', bornAtAge: null }), 90)).toBe(false);
    expect(mayDie(member({ characterId: 'a', diedAtAge: 40 }), 90)).toBe(false);
    expect(mayDie(member({ characterId: 'a' }), 40)).toBe(true);
  });

  it("is never the character's child while under 18", () => {
    const child = member({ characterId: 'kid', kind: 'child', bornAtAge: 30 });
    for (let age = 30; age < 48; age++) expect(mayDie(child, age)).toBe(false);
  });
});

describe('a death coming due', () => {
  const old = member({ characterId: 'gran', bornAtAge: -55 });
  const friend = member({ characterId: 'friend', kind: 'friend', bornAtAge: 0 });

  it('takes someone old, in some situations and not all', () => {
    const n = deaths({
      stage: 4,
      characterAge: 40,
      cast: [old, friend],
      deathsInStage: 0,
      taken: false,
    });
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(400);
  });

  it('is always the same for the same seed', () => {
    const input = {
      stage: 4,
      characterAge: 45,
      cast: [old, friend],
      deathsInStage: 0,
      taken: false,
    };
    for (let seed = 1; seed < 50; seed++) {
      expect(deathDue({ ...input, seed })).toBe(deathDue({ ...input, seed }));
    }
  });

  it('never takes the last one living', () => {
    const veryOld = member({ characterId: 'gran', bornAtAge: -55 });
    expect(
      deaths({ stage: 6, characterAge: 80, cast: [veryOld], deathsInStage: 0, taken: false })
    ).toBe(0);
    const gone = member({ characterId: 'gone', diedAtAge: 60 });
    expect(
      deaths({ stage: 6, characterAge: 80, cast: [veryOld, gone], deathsInStage: 0, taken: false })
    ).toBe(0);
  });

  it('holds to one death a stage in stages 1 to 3 and two after', () => {
    expect([1, 2, 3, 4, 5, 6].map(maxDeathsInStage)).toEqual([1, 1, 1, 2, 2, 2]);
    const cast = [member({ characterId: 'a', bornAtAge: -80 }), old, friend];
    expect(deaths({ stage: 3, characterAge: 30, cast, deathsInStage: 1, taken: false })).toBe(0);
    expect(
      deaths({ stage: 4, characterAge: 40, cast, deathsInStage: 1, taken: false })
    ).toBeGreaterThan(0);
    expect(deaths({ stage: 4, characterAge: 40, cast, deathsInStage: 2, taken: false })).toBe(0);
  });

  it('never comes in a situation that is already something else', () => {
    const cast = [member({ characterId: 'a', bornAtAge: -80 }), friend];
    expect(deaths({ stage: 5, characterAge: 60, cast, deathsInStage: 0, taken: true })).toBe(0);
  });

  it('never shares a situation with anything else the situation already is', () => {
    const plain = {
      first: false,
      opensStage: false,
      final: false,
      fork: false,
      mustReveal: false,
      crisis: false,
      turning: 'no' as const,
    };
    expect(situationTaken(plain)).toBe(false);
    // The life's first situation, a stage's opening one, and the life's last.
    expect(situationTaken({ ...plain, first: true })).toBe(true);
    expect(situationTaken({ ...plain, opensStage: true })).toBe(true);
    expect(situationTaken({ ...plain, final: true })).toBe(true);
    // A fork, the twist's reveal, a crisis.
    expect(situationTaken({ ...plain, fork: true })).toBe(true);
    expect(situationTaken({ ...plain, mustReveal: true })).toBe(true);
    expect(situationTaken({ ...plain, crisis: true })).toBe(true);
    // A situation the stage's turning point may land on, or must (the 16th).
    expect(situationTaken({ ...plain, turning: 'may' })).toBe(true);
    expect(situationTaken({ ...plain, turning: 'must' })).toBe(true);
  });

  it('takes one at a time, the oldest asked first', () => {
    const ancient = member({ characterId: 'ancient', bornAtAge: -90 });
    const cast = [friend, old, ancient];
    // 16 + 90 = 106: certain.
    expect(
      deathDue({ stage: 1, characterAge: 16, cast, deathsInStage: 0, taken: false, seed: 7 })
    ).toBe('ancient');
  });
});

describe('what the app is told of a death', () => {
  it('gives a birth year from the life and a year and month of death', () => {
    expect(bornYear('2026-12-19', -28)).toBe(1982);
    expect(bornYear('2026-12-19', 14)).toBe(2024);
    expect(bornYear('2026-12-19', null)).toBeNull();
    expect(diedWhen('2061-03-04')).toEqual({ year: 2061, month: 3 });
  });

  it('seeds a situation the same way every time, and differently from the next', () => {
    expect(situationSeed('s', 4)).toBe(situationSeed('s', 4));
    expect(situationSeed('s', 4)).not.toBe(situationSeed('s', 5));
  });
});
