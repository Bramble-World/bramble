import { describe, expect, it } from 'vitest';
import { daysBetween } from './clock';
import { LIFE_STAGES } from './stages';
import {
  TURNING_POINT_BY,
  TURNING_POINT_FROM,
  barMovements,
  birthdayAt,
  fallbackHook,
  finalDue,
  keyChoicesOf,
  landsTurningPoint,
  TAIL_RESERVE_DAYS,
  stageBreakDue,
  paceUntil,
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
  const started = '2026-12-19';

  it("shares a stage's days over the situations up to the 12th, keeping some back for the four after", () => {
    // 730 days left, 28 kept back, 10 situations before the 12th: 71 days each.
    expect(paceUntil({ date: started, endsOn: '2028-12-18', stage: 1, inStage: 2 })).toBe(
      '2027-02-28'
    );
    // A later stage keeps 120 days back.
    const until = paceUntil({ date: '2028-12-19', endsOn: '2035-12-18', stage: 2, inStage: 2 })!;
    expect(daysBetween('2028-12-19', until)).toBe(
      Math.ceil((daysBetween('2028-12-19', '2035-12-18') - TAIL_RESERVE_DAYS(2)) / 10)
    );
  });

  it("never lets the clock reach the stage's last day while a situation may still come, whatever is asked", () => {
    for (const { stage, toAge } of LIFE_STAGES) {
      if (toAge === null) continue;
      const endsOn = stageEndsOn(started, stage)!;
      let date = stageStartsOn(started, stage);
      for (let n = 2; n <= TURNING_POINT_BY; n++) {
        // A writer that always takes everything it is allowed.
        const until = paceUntil({ date, endsOn, stage, inStage: n })!;
        expect(until >= date).toBe(true);
        if (n < TURNING_POINT_BY) {
          expect(until < endsOn).toBe(true);
          // And every situation from the 12th on has days of its own to move in.
          if (n >= TURNING_POINT_FROM) expect(daysBetween(date, until)).toBeGreaterThanOrEqual(1);
        } else {
          expect(until).toBe(endsOn);
        }
        date = until;
      }
    }
  });

  it('lets no time pass when the stage has none left to share, and never goes back', () => {
    // On the last day already (a clock from before pacing): the same day.
    expect(paceUntil({ date: '2028-12-18', endsOn: '2028-12-18', stage: 1, inStage: 14 })).toBe(
      '2028-12-18'
    );
    // Three days left for four situations: none for this one, all for the 16th.
    expect(paceUntil({ date: '2028-12-15', endsOn: '2028-12-18', stage: 1, inStage: 13 })).toBe(
      '2028-12-15'
    );
    expect(paceUntil({ date: '2028-12-15', endsOn: '2028-12-18', stage: 1, inStage: 16 })).toBe(
      '2028-12-18'
    );
    // Past the last day: where it is.
    expect(paceUntil({ date: '2029-01-05', endsOn: '2028-12-18', stage: 1, inStage: 3 })).toBe(
      '2029-01-05'
    );
  });

  it('in the last stage shares the years to the 12th and then gives all that is left; no limit before an age is rolled', () => {
    const endsOn = '2094-12-19';
    const until = paceUntil({ date: '2075-12-19', endsOn, stage: 6, inStage: 2 })!;
    expect(daysBetween('2075-12-19', until)).toBe(
      Math.ceil(daysBetween('2075-12-19', endsOn) / 11)
    );
    expect(paceUntil({ date: '2090-01-01', endsOn, stage: 6, inStage: 12 })).toBe(endsOn);
    expect(paceUntil({ date: '2090-01-01', endsOn: null, stage: 6, inStage: 3 })).toBeNull();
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

describe('whether a life is at the break between two stages', () => {
  const turningPoint = { endsStage: true, answered: true, age: 17 };

  it("is when the stage's turning point has been answered and the next stage has not begun", () => {
    expect(stageBreakDue({ ended: false, sessionStage: 1, last: turningPoint })).toBe(true);
  });

  it('is not before the turning point is answered, or on any other beat', () => {
    expect(
      stageBreakDue({ ended: false, sessionStage: 1, last: { ...turningPoint, answered: false } })
    ).toBe(false);
    expect(
      stageBreakDue({ ended: false, sessionStage: 1, last: { ...turningPoint, endsStage: false } })
    ).toBe(false);
    expect(stageBreakDue({ ended: false, sessionStage: 1, last: null })).toBe(false);
  });

  it('is over once the next stage has begun, and never in a life that has ended', () => {
    // The session has moved on to stage 2; the beat was stage 1's.
    expect(stageBreakDue({ ended: false, sessionStage: 2, last: turningPoint })).toBe(false);
    expect(stageBreakDue({ ended: true, sessionStage: 1, last: turningPoint })).toBe(false);
    expect(
      stageBreakDue({ ended: false, sessionStage: 1, last: { ...turningPoint, age: null } })
    ).toBe(false);
  });

  it('never comes after the last stage: that one ends with the life', () => {
    const last = LIFE_STAGES.at(-1)!;
    expect(
      stageBreakDue({
        ended: false,
        sessionStage: last.stage,
        last: { ...turningPoint, age: last.fromAge + 3 },
      })
    ).toBe(false);
  });
});
