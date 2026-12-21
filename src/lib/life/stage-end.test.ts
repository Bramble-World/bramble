import { describe, expect, it } from 'vitest';
import {
  TURNING_POINT_BY,
  TURNING_POINT_FROM,
  barMovements,
  birthdayAt,
  fallbackHook,
  finalDue,
  keyChoicesOf,
  landsTurningPoint,
  paceFor,
  paceMonths,
  stageBreakOf,
  stageEndsOn,
  stageStartsOn,
  tidyHook,
  turningPoint,
  type RecapBeat,
} from './stage-end';

const beat = (over: Partial<RecapBeat>): RecapBeat => ({
  turnId: 't',
  age: 16,
  label: 'say yes',
  line: 'it came off.',
  tier: 'fine',
  fork: false,
  steps: {},
  ...over,
});

describe('the turning point', () => {
  it('is not due before the 12th situation, may land from the 12th, and is forced at the 16th', () => {
    expect(TURNING_POINT_FROM).toBe(12);
    expect(TURNING_POINT_BY).toBe(16);
    for (let n = 1; n <= 11; n++) expect(turningPoint(2, n)).toBe('no');
    for (let n = 12; n <= 15; n++) expect(turningPoint(2, n)).toBe('may');
    expect(turningPoint(2, 16)).toBe('must');
    expect(turningPoint(2, 19)).toBe('must');
  });

  it('never comes in the last stage, which ends with the life', () => {
    for (let n = 1; n <= 20; n++) expect(turningPoint(6, n)).toBe('no');
  });

  it("counts the writer's mark only where one may land", () => {
    expect(landsTurningPoint('no', true)).toBe(false);
    expect(landsTurningPoint('may', false)).toBe(false);
    expect(landsTurningPoint('may', true)).toBe(true);
    expect(landsTurningPoint('must', false)).toBe(true);
  });
});

describe("a stage's days", () => {
  it('starts on the birthday of its first age and ends the day before they are too old for it', () => {
    expect(stageStartsOn('2026-12-19', 1)).toBe('2026-12-19');
    expect(stageStartsOn('2026-12-19', 2)).toBe('2028-12-19');
    expect(stageEndsOn('2026-12-19', 1)).toBe('2028-12-18');
    expect(stageEndsOn('2026-12-19', 2)).toBe('2035-12-18');
    expect(stageEndsOn('2026-03-01', 1)).toBe('2028-02-29');
  });

  it('keeps a 29 February birthday on the 28th in other years', () => {
    expect(birthdayAt('2028-02-29', 17)).toBe('2029-02-28');
    expect(birthdayAt('2028-02-29', 20)).toBe('2032-02-29');
  });

  it('ends the last stage on the birthday the life ends at, and has no end until that is rolled', () => {
    expect(stageEndsOn('2026-12-19', 6)).toBeNull();
    expect(stageEndsOn('2026-12-19', 6, 84)).toBe('2094-12-19');
  });
});

describe('pacing', () => {
  it("shares the stage's time over the situations up to the 12th", () => {
    expect(paceMonths({ inStage: 1, monthsLeft: 24, mostJump: 4 })).toBe(2);
    expect(paceMonths({ inStage: 7, monthsLeft: 12, mostJump: 4 })).toBe(2);
    expect(paceMonths({ inStage: 1, monthsLeft: 84, mostJump: 36 })).toBe(7);
  });

  it('gives all that is left from the 12th on, never more than one jump', () => {
    expect(paceMonths({ inStage: 12, monthsLeft: 9, mostJump: 36 })).toBe(9);
    expect(paceMonths({ inStage: 14, monthsLeft: 90, mostJump: 36 })).toBe(36);
    expect(paceMonths({ inStage: 14, monthsLeft: 0, mostJump: 36 })).toBe(0);
  });

  it('reads the months left from the clock, and is the cap of one jump with no end', () => {
    expect(paceFor({ date: '2026-12-19', endsOn: '2028-12-18', inStage: 1, mostJump: 4 })).toBe(2);
    expect(paceFor({ date: '2091-01-01', endsOn: null, inStage: 3, mostJump: 36 })).toBe(36);
  });
});

describe('the last situation of old age', () => {
  it('is due once the clock reaches the age rolled, only in the last stage', () => {
    expect(finalDue({ stage: 6, inStage: 5, age: 83, finalAge: 84 })).toBe(false);
    expect(finalDue({ stage: 6, inStage: 5, age: 84, finalAge: 84 })).toBe(true);
    expect(finalDue({ stage: 5, inStage: 5, age: 84, finalAge: 84 })).toBe(false);
  });

  it('is forced at the 16th situation of the last stage', () => {
    expect(finalDue({ stage: 6, inStage: 15, age: 70, finalAge: 90 })).toBe(false);
    expect(finalDue({ stage: 6, inStage: 16, age: 70, finalAge: 90 })).toBe(true);
  });

  it('is never due before an age is rolled', () => {
    expect(finalDue({ stage: 6, inStage: 16, age: 99, finalAge: null })).toBe(false);
  });
});

describe('the recap', () => {
  it('says which way each bar went across the stage, never by how much', () => {
    expect(
      barMovements([
        { happiness: 3, money: -2 },
        { happiness: -1, money: -4, health: 0 },
      ])
    ).toEqual({ happiness: 'up', health: 'level', money: 'down', reputation: 'level' });
  });

  it('keeps up to three choices, forks first, then the biggest, in the order made', () => {
    const picked = keyChoicesOf([
      beat({ turnId: 'a', steps: { happiness: 1 } }),
      beat({ turnId: 'b', tier: 'disaster', steps: { health: -5 } }),
      beat({ turnId: 'c', steps: {} }),
      beat({ turnId: 'd', fork: true }),
      beat({ turnId: 'e', tier: 'great', steps: { money: 4 } }),
    ]);
    expect(picked.map((choice) => choice.turnId)).toEqual(['b', 'd', 'e']);
  });

  it("never shows a typed reply's words or a choice with no result line", () => {
    const picked = keyChoicesOf([
      beat({ turnId: 'typed', label: null, fork: true }),
      beat({ turnId: 'unsettled', line: null, tier: 'disaster' }),
      beat({ turnId: 'ok' }),
    ]);
    expect(picked.map((choice) => choice.turnId)).toEqual(['ok']);
  });
});

describe('the break', () => {
  it('names the next stage and the age it starts at, with a hook and the recap', () => {
    const made = stageBreakOf({
      stage: 1,
      hook: '  You have a letter from State.  ',
      beats: [beat({ steps: { happiness: 2 } })],
    });
    expect(made).toEqual({
      stage: 1,
      nextStage: 2,
      nextAge: 18,
      hook: 'you have a letter from state.',
      recap: {
        choices: [{ label: 'say yes', line: 'it came off.', age: 16 }],
        bars: { happiness: 'up', health: 'level', money: 'level', reputation: 'level' },
      },
    });
  });

  it('falls back to a plain hook when the writer gave none that can be used', () => {
    expect(tidyHook('x'.repeat(91))).toBeNull();
    expect(stageBreakOf({ stage: 3, hook: null, beats: [] })?.hook).toBe(fallbackHook(35));
  });

  it('has none after the last stage', () => {
    expect(stageBreakOf({ stage: 6, hook: null, beats: [] })).toBeNull();
  });
});
