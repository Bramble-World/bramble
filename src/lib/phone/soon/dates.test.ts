import { describe, expect, it } from 'vitest';
import {
  addDays,
  canonicalTimeZone,
  cleanTime,
  isMonth,
  isTimeZone,
  localDate,
  monthBounds,
  resolveWhen,
  startsAt,
  timeLabel,
  type PlanWhen,
} from './dates';

const when = (over: Partial<PlanWhen>): PlanWhen => ({
  day: 'today',
  weekday: null,
  inDays: null,
  month: null,
  dayOfMonth: null,
  time: null,
  ...over,
});

// Saturday 2026-12-05, 15:00 in New York (20:00 UTC).
const SATURDAY_AFTERNOON_NY = new Date('2026-12-05T20:00:00Z');

describe('time zones', () => {
  it('takes IANA names and refuses anything else', () => {
    for (const zone of [
      'America/New_York',
      'Europe/London',
      'UTC',
      'America/Argentina/Buenos_Aires',
      'Etc/GMT+5',
    ]) {
      expect(isTimeZone(zone), zone).toBe(true);
    }
    for (const zone of [
      '',
      'Mars/Olympus',
      '+05:00',
      'GMT+5:00',
      'America/New York',
      '../etc',
      'a'.repeat(65),
      "Europe/London'; drop",
    ]) {
      expect(isTimeZone(zone), zone).toBe(false);
    }
  });
});

describe('canonicalTimeZone', () => {
  it('stores the canonical spelling, and nothing for a non-zone', () => {
    expect(canonicalTimeZone('america/new_york')).toBe('America/New_York');
    expect(canonicalTimeZone('Europe/London')).toBe('Europe/London');
    expect(canonicalTimeZone('+05:00')).toBeNull();
  });
});

describe('resolveWhen', () => {
  it('lands "saturday" asked on a saturday on the next one, a week away', () => {
    expect(
      resolveWhen(
        when({ day: 'weekday', weekday: 'saturday' }),
        SATURDAY_AFTERNOON_NY,
        'America/New_York'
      )
    ).toEqual({ date: '2026-12-12', time: null, timeZone: 'America/New_York', approximate: false });
    // "today" is today.
    expect(
      resolveWhen(when({ day: 'today', time: '21:00' }), SATURDAY_AFTERNOON_NY, 'America/New_York')
        ?.date
    ).toBe('2026-12-05');
  });

  it('lands every weekday on the coming one', () => {
    const got = (['sunday', 'monday', 'friday'] as const).map(
      (weekday) =>
        resolveWhen(when({ day: 'weekday', weekday }), SATURDAY_AFTERNOON_NY, 'America/New_York')
          ?.date
    );
    expect(got).toEqual(['2026-12-06', '2026-12-07', '2026-12-11']);
  });

  it("works in the player's zone: the same instant is a different day across the world", () => {
    // 2026-12-05 23:30 in New York is already Sunday the 6th in London and Tokyo.
    const late = new Date('2026-12-06T04:30:00Z');
    expect(resolveWhen(when({ day: 'tomorrow' }), late, 'America/New_York')?.date).toBe(
      '2026-12-06'
    );
    expect(resolveWhen(when({ day: 'tomorrow' }), late, 'Europe/London')?.date).toBe('2026-12-07');
    expect(resolveWhen(when({ day: 'tomorrow' }), late, 'Pacific/Kiritimati')?.date).toBe(
      '2026-12-07'
    );
    expect(resolveWhen(when({ day: 'tomorrow' }), late, 'Pacific/Pago_Pago')?.date).toBe(
      '2026-12-06'
    );
    // And "saturday", asked late on a New York saturday, is next week's there,
    // while in London it is already sunday and saturday is six days off.
    expect(
      resolveWhen(when({ day: 'weekday', weekday: 'saturday' }), late, 'America/New_York')?.date
    ).toBe('2026-12-12');
    expect(
      resolveWhen(when({ day: 'weekday', weekday: 'saturday' }), late, 'Europe/London')?.date
    ).toBe('2026-12-12');
  });

  it('counts days on the calendar, so daylight saving never moves a plan to another day', () => {
    // The night the clocks go forward in New York (2026-03-08) and back (2026-11-01).
    const beforeSpring = new Date('2026-03-08T04:30:00Z'); // 23:30 EST on the 7th
    expect(resolveWhen(when({ day: 'tomorrow' }), beforeSpring, 'America/New_York')?.date).toBe(
      '2026-03-08'
    );
    expect(
      resolveWhen(when({ day: 'in_days', inDays: 2 }), beforeSpring, 'America/New_York')?.date
    ).toBe('2026-03-09');
    const beforeFall = new Date('2026-11-01T03:30:00Z'); // 23:30 EDT on Oct 31
    expect(resolveWhen(when({ day: 'tomorrow' }), beforeFall, 'America/New_York')?.date).toBe(
      '2026-11-01'
    );
    expect(
      resolveWhen(when({ day: 'weekday', weekday: 'sunday' }), beforeFall, 'America/New_York')?.date
    ).toBe('2026-11-01');
    // A whole week across the change is still seven calendar days.
    expect(
      resolveWhen(
        when({ day: 'in_days', inDays: 7 }),
        new Date('2026-03-05T17:00:00Z'),
        'America/New_York'
      )?.date
    ).toBe('2026-03-12');
  });

  it('uses UTC and says so when the zone is unknown or not a zone', () => {
    expect(resolveWhen(when({ day: 'tomorrow' }), SATURDAY_AFTERNOON_NY, null)).toEqual({
      date: '2026-12-06',
      time: null,
      timeZone: 'UTC',
      approximate: true,
    });
    expect(
      resolveWhen(when({ day: 'today' }), SATURDAY_AFTERNOON_NY, 'Not/AZone')?.approximate
    ).toBe(true);
  });

  it('reads a date of the month as the next time it comes', () => {
    const at = SATURDAY_AFTERNOON_NY; // Dec 5
    const ny = 'America/New_York';
    expect(resolveWhen(when({ day: 'date', dayOfMonth: 14 }), at, ny)?.date).toBe('2026-12-14');
    expect(resolveWhen(when({ day: 'date', dayOfMonth: 5 }), at, ny)?.date).toBe('2026-12-05');
    expect(resolveWhen(when({ day: 'date', dayOfMonth: 2 }), at, ny)?.date).toBe('2027-01-02');
    expect(resolveWhen(when({ day: 'date', month: 1, dayOfMonth: 2 }), at, ny)?.date).toBe(
      '2027-01-02'
    );
    expect(resolveWhen(when({ day: 'date', month: 12, dayOfMonth: 25 }), at, ny)?.date).toBe(
      '2026-12-25'
    );
    // The 31st, said in a month without one, is the next month that has it.
    const nov = new Date('2026-11-10T17:00:00Z');
    expect(resolveWhen(when({ day: 'date', dayOfMonth: 31 }), nov, ny)?.date).toBe('2026-12-31');
    // Not dates at all.
    expect(resolveWhen(when({ day: 'date', month: 2, dayOfMonth: 30 }), at, ny)).toBeNull();
    expect(resolveWhen(when({ day: 'date', dayOfMonth: null }), at, ny)).toBeNull();
    expect(resolveWhen(when({ day: 'date', month: 13, dayOfMonth: 1 }), at, ny)).toBeNull();
  });

  it('refuses words that make no date', () => {
    const ny = 'America/New_York';
    expect(
      resolveWhen(when({ day: 'weekday', weekday: null }), SATURDAY_AFTERNOON_NY, ny)
    ).toBeNull();
    expect(resolveWhen(when({ day: 'in_days', inDays: 0 }), SATURDAY_AFTERNOON_NY, ny)).toBeNull();
    expect(resolveWhen(when({ day: 'in_days', inDays: 61 }), SATURDAY_AFTERNOON_NY, ny)).toBeNull();
    expect(
      resolveWhen(when({ day: 'in_days', inDays: 1.5 }), SATURDAY_AFTERNOON_NY, ny)
    ).toBeNull();
  });

  it('keeps a time only when it is one', () => {
    const ny = 'America/New_York';
    expect(resolveWhen(when({ time: '9:05' }), SATURDAY_AFTERNOON_NY, ny)?.time).toBe('09:05');
    expect(resolveWhen(when({ time: '25:00' }), SATURDAY_AFTERNOON_NY, ny)?.time).toBeNull();
    expect(resolveWhen(when({ time: '9 pm' }), SATURDAY_AFTERNOON_NY, ny)?.time).toBeNull();
  });
});

describe('helpers', () => {
  it('formats times as the calendar shows them', () => {
    expect(timeLabel('21:00')).toBe('9:00 pm');
    expect(timeLabel('00:30')).toBe('12:30 am');
    expect(timeLabel('12:00')).toBe('12:00 pm');
    expect(timeLabel(null)).toBeNull();
    expect(cleanTime(' 7:30 ')).toBe('07:30');
  });

  it('knows months and their bounds', () => {
    expect(monthBounds('2028-02')).toEqual({ first: '2028-02-01', last: '2028-02-29' });
    expect(monthBounds('2026-12')).toEqual({ first: '2026-12-01', last: '2026-12-31' });
    expect(isMonth('2026-12')).toBe(true);
    for (const bad of ['2026-13', '2026-1', '26-12', '2026-12-01', '1999-12'])
      expect(isMonth(bad)).toBe(false);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(localDate(new Date('2026-12-06T04:30:00Z'), 'America/New_York')).toBe('2026-12-05');
  });

  it('gives the instant a plan starts, across daylight saving', () => {
    expect(startsAt('2026-12-12', '21:00', 'America/New_York')?.toISOString()).toBe(
      '2026-12-13T02:00:00.000Z'
    );
    expect(startsAt('2026-07-04', '21:00', 'America/New_York')?.toISOString()).toBe(
      '2026-07-05T01:00:00.000Z'
    );
    // 2:30 am doesn't exist on 2026-03-08 in New York: it reads as 3:30 am EDT.
    expect(startsAt('2026-03-08', '02:30', 'America/New_York')?.toISOString()).toBe(
      '2026-03-08T07:30:00.000Z'
    );
    expect(startsAt('2026-03-08', '12:00', 'America/New_York')?.toISOString()).toBe(
      '2026-03-08T16:00:00.000Z'
    );
    expect(startsAt('2026-12-12', null, 'America/New_York')).toBeNull();
  });
});
