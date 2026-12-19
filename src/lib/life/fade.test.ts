import { describe, expect, it } from 'vitest';
import {
  FADE_AFTER_YEARS,
  FADE_FLOOR,
  FADE_PER_YEAR,
  FAMILY_FADE_FLOOR,
  fadeFloor,
  fadeOwed,
  fadeStep,
  isFamilyTie,
} from './fade';

describe('closeness fades by life-years', () => {
  it('owes nothing until the set number of life-years have gone by without them', () => {
    expect(FADE_AFTER_YEARS).toBe(2);
    expect(fadeOwed('2026-12-18', '2026-12-18')).toBe(0);
    expect(fadeOwed('2026-12-18', '2028-12-17')).toBe(0);
    expect(fadeOwed('2026-12-18', '2029-12-17')).toBe(0);
    // The third whole year without them is the first that costs.
    expect(fadeOwed('2026-12-18', '2029-12-18')).toBe(FADE_PER_YEAR);
    expect(fadeOwed('2026-12-18', '2036-12-18')).toBe(8 * FADE_PER_YEAR);
    // Never from a date before they were last seen.
    expect(fadeOwed('2030-01-01', '2026-01-01')).toBe(0);
  });

  it('takes small steps: what is owed less what was already taken', () => {
    expect(FADE_PER_YEAR).toBeLessThanOrEqual(5);
    const base = { closeness: 70, seenOn: '2026-12-18', relationship: 'best friend' };
    expect(fadeStep({ ...base, date: '2029-12-18', faded: 0 })).toEqual({
      step: FADE_PER_YEAR,
      faded: FADE_PER_YEAR,
    });
    // Asked again for the same date: nothing more.
    expect(fadeStep({ ...base, closeness: 67, date: '2029-12-18', faded: FADE_PER_YEAR })).toEqual({
      step: 0,
      faded: FADE_PER_YEAR,
    });
    // A three-year jump later takes three years' worth, and no more.
    expect(
      fadeStep({ ...base, closeness: 67, date: '2032-12-18', faded: FADE_PER_YEAR }).step
    ).toBe(3 * FADE_PER_YEAR);
  });

  it('never goes below the floor, which is higher for family', () => {
    expect(FAMILY_FADE_FLOOR).toBeGreaterThan(FADE_FLOOR);
    expect(fadeFloor('mom')).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('older brother')).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('your daughter')).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('husband')).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('ex-husband')).toBe(FADE_FLOOR);
    expect(fadeFloor('rival')).toBe(FADE_FLOOR);
    expect(fadeFloor(null)).toBe(FADE_FLOOR);
    expect(isFamilyTie("your best friend's brother")).toBe(false);

    const long = { seenOn: '2026-01-01', date: '2066-01-01', faded: 0 };
    const mom = fadeStep({ ...long, closeness: 60, relationship: 'mom' });
    expect(60 - mom.step).toBe(FAMILY_FADE_FLOOR);
    const rival = fadeStep({ ...long, closeness: 30, relationship: 'rival' });
    expect(30 - rival.step).toBe(FADE_FLOOR);
    // Already under the floor: left where they are, never raised.
    expect(fadeStep({ ...long, closeness: 10, relationship: 'mom' }).step).toBe(0);
  });
});

describe('the family floor, by kind', () => {
  it('holds for family and for the character\u2019s children, whatever the words', () => {
    expect(fadeFloor('your eldest', 'child')).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('the one who raised you', 'family')).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('boss', 'work')).toBe(FADE_FLOOR);
    expect(fadeFloor('roommate', 'friend')).toBe(FADE_FLOOR);
    // Without a kind (dealt before kinds were kept), the words decide.
    expect(fadeFloor('mom', null)).toBe(FAMILY_FADE_FLOOR);
    expect(fadeFloor('rival')).toBe(FADE_FLOOR);
  });
});
