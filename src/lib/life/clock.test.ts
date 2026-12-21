import { describe, expect, it } from 'vitest';
import {
  advanceClock,
  ageAsked,
  latestStamp,
  ageOn,
  dateLabelOf,
  maxJumpMonths,
  monthsBetween,
  nextBirthday,
} from './clock';

describe('age', () => {
  it('is 16 on the day the life starts and turns over on each birthday', () => {
    expect(ageOn('2026-12-18', '2026-12-18')).toBe(16);
    expect(ageOn('2026-12-18', '2027-12-17')).toBe(16);
    expect(ageOn('2026-12-18', '2027-12-18')).toBe(17);
    expect(ageOn('2026-12-18', '2028-12-18')).toBe(18);
    expect(ageOn('2026-12-18', '2050-06-01')).toBe(39);
  });

  it('has a leap-day birthday on the 28th in other years', () => {
    expect(ageOn('2028-02-29', '2029-02-27')).toBe(16);
    expect(ageOn('2028-02-29', '2029-02-28')).toBe(17);
  });
});

describe('months between two days', () => {
  it('counts whole months only', () => {
    expect(monthsBetween('2027-01-31', '2027-02-27')).toBe(0);
    // A month from the 31st is the month's last day, as the clock moves it.
    expect(monthsBetween('2027-01-31', '2027-02-28')).toBe(1);
    expect(monthsBetween('2027-01-15', '2027-02-15')).toBe(1);
    expect(monthsBetween('2027-01-15', '2030-01-14')).toBe(35);
    expect(monthsBetween('2027-01-15', '2030-01-15')).toBe(36);
  });
});

describe('moving the clock', () => {
  const clock = { startedOn: '2026-12-18', date: '2026-12-18' };

  it('moves by what the writer said, in days, weeks, months or years', () => {
    expect(advanceClock(clock, { amount: 3, unit: 'days' }, 1).date).toBe('2026-12-21');
    expect(advanceClock(clock, { amount: 2, unit: 'weeks' }, 1).date).toBe('2027-01-01');
    expect(advanceClock(clock, { amount: 2, unit: 'months' }, 1).date).toBe('2027-02-18');
    expect(
      advanceClock({ ...clock, date: '2029-01-31' }, { amount: 1, unit: 'months' }, 2).date
    ).toBe('2029-02-28');
    expect(
      advanceClock({ ...clock, date: '2030-03-10' }, { amount: 2, unit: 'years' }, 2).date
    ).toBe('2032-03-10');
  });

  it('says the age, the stage and the whole months that passed', () => {
    const next = advanceClock(
      { startedOn: '2026-12-18', date: '2028-11-20' },
      { amount: 5, unit: 'weeks' },
      1
    );
    expect(next).toEqual({ date: '2028-12-25', age: 18, stage: 2, jumpMonths: 1 });
    expect(advanceClock(clock, { amount: 6, unit: 'days' }, 1).jumpMonths).toBe(0);
  });

  it('never goes backwards, whatever the writer says', () => {
    expect(advanceClock(clock, { amount: -4, unit: 'months' }, 1).date).toBe('2026-12-18');
    expect(advanceClock(clock, { amount: Number.NaN, unit: 'days' }, 1).date).toBe('2026-12-18');
  });

  it('holds a jump to the most a stage allows: months at 16, a few years after', () => {
    const first = maxJumpMonths(1);
    const later = maxJumpMonths(3);
    expect(first).toBeLessThan(later);
    const held = advanceClock(clock, { amount: 30, unit: 'years' }, 1);
    expect(monthsBetween(clock.date, held.date)).toBe(first);
    const heldLater = advanceClock(
      { ...clock, date: '2040-01-01' },
      { amount: 9000, unit: 'days' },
      3
    );
    expect(monthsBetween('2040-01-01', heldLater.date)).toBeLessThanOrEqual(later);
    expect(heldLater.date > '2040-01-01').toBe(true);
  });
});

describe('a stage that has run long', () => {
  it('moves on by at least the floor, however little the writer said', () => {
    const clock = { startedOn: '2026-12-18', date: '2027-05-01' };
    expect(advanceClock(clock, { amount: 2, unit: 'days' }, 1, 2).date).toBe('2027-07-01');
    expect(advanceClock(clock, { amount: 3, unit: 'months' }, 1, 2).date).toBe('2027-08-01');
  });
});

describe('the date on the lock screen', () => {
  it("is the life's date in words", () => {
    expect(dateLabelOf('2027-03-04')).toBe('Thursday, March 4');
    expect(dateLabelOf('2031-12-25')).toBe('Thursday, December 25');
  });
});

describe('the birthday', () => {
  it('is the day the life started, each year, and is the day the age turns over', () => {
    expect(nextBirthday('2026-12-18', 16)).toBe('2027-12-18');
    expect(nextBirthday('2026-12-18', 17)).toBe('2028-12-18');
    expect(ageOn('2026-12-18', '2028-12-17')).toBe(17);
    expect(ageOn('2026-12-18', nextBirthday('2026-12-18', 17))).toBe(18);
    expect(nextBirthday('2028-02-29', 16)).toBe('2029-02-28');
  });
});

describe('what a beat can be stamped with, whatever jump is written', () => {
  const clock = { startedOn: '2027-03-04', date: '2028-09-04' }; // 17 and six months

  it('is the cap away at the latest: four months in the first stage', () => {
    expect(latestStamp(clock, 1)).toEqual({ date: '2029-01-04', age: 17 });
    // Two months short of 18: the cap reaches the birthday.
    expect(latestStamp({ ...clock, date: '2029-01-04' }, 1)).toEqual({
      date: '2029-05-04',
      age: 18,
    });
    // Later stages jump up to three years.
    expect(latestStamp({ startedOn: '2027-03-04', date: '2030-03-04' }, 2)).toEqual({
      date: '2033-03-04',
      age: 22,
    });
  });

  it('is never earlier than the least a long stage must move', () => {
    expect(latestStamp(clock, 1, 6).date).toBe('2029-03-04');
  });

  it('knows the age the writer asked for, before the cap', () => {
    expect(ageAsked(clock, { amount: 1, unit: 'years' })).toBe(18);
    expect(ageAsked(clock, { amount: 2, unit: 'months' })).toBe(17);
    expect(ageAsked(clock, { amount: 30, unit: 'weeks' })).toBe(18);
    expect(ageAsked(clock, { amount: 0, unit: 'days' })).toBe(17);
    // And the stamp for the same jump is the capped one.
    expect(advanceClock(clock, { amount: 1, unit: 'years' }, 1).age).toBe(17);
  });
});

describe("a stage's own limits on the clock", () => {
  const clock = { startedOn: '2026-12-19', date: '2028-06-19' };

  it('holds a jump to the most months the stage paces it at', () => {
    const moved = advanceClock(clock, { amount: 3, unit: 'months' }, 1, 0, { mostMonths: 1 });
    expect(moved.date).toBe('2028-07-19');
    expect(advanceClock(clock, { amount: 90, unit: 'days' }, 1, 0, { mostMonths: 1 }).date).toBe(
      '2028-07-19'
    );
  });

  it("never passes the stage's last day, whatever the writer or the floor says", () => {
    const limit = { notAfter: '2028-12-18' };
    const moved = advanceClock(
      { ...clock, date: '2028-11-01' },
      { amount: 4, unit: 'months' },
      1,
      0,
      limit
    );
    expect(moved.date).toBe('2028-12-18');
    expect(moved.age).toBe(17);
    expect(
      advanceClock({ ...clock, date: '2028-12-01' }, { amount: 0, unit: 'days' }, 1, 2, limit).date
    ).toBe('2028-12-18');
  });

  it('never goes back, even when the clock is already past the limit', () => {
    const moved = advanceClock(
      { ...clock, date: '2029-01-05' },
      { amount: 1, unit: 'months' },
      1,
      0,
      {
        notAfter: '2028-12-18',
      }
    );
    expect(moved.date).toBe('2029-01-05');
  });

  it('tells the writer the latest date within the limits', () => {
    expect(latestStamp(clock, 1, 0, { mostMonths: 2, notAfter: '2028-12-18' })).toEqual({
      date: '2028-08-19',
      age: 17,
    });
  });
});
