import { describe, expect, it } from 'vitest';
import {
  batteryAt,
  batteryMsAt,
  ENERGY_LIMIT,
  ENERGY_LOOKBACK_MS,
  nextPointAfter,
  POINT_MS,
} from './energy.service';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const T = new Date('2026-12-09T13:00:00Z');
const at = (ms: number) => new Date(T.getTime() + ms);
/** `count` points spent at once, at `when`. */
const burst = (count: number, when: Date) => Array.from({ length: count }, () => when);

describe('batteryAt', () => {
  it('is full for a fresh player, with nothing coming back', () => {
    expect(batteryAt([], T)).toEqual({
      remaining: ENERGY_LIMIT,
      limit: ENERGY_LIMIT,
      resetsAt: null,
      fullAt: null,
    });
  });

  it('gives a spent point back an hour later', () => {
    const spent = [T];
    expect(batteryAt(spent, T)).toEqual({
      remaining: 19,
      limit: 20,
      resetsAt: at(HOUR),
      fullAt: at(HOUR),
    });
    expect(batteryAt(spent, at(HOUR - 1)).remaining).toBe(19);
    expect(batteryAt(spent, at(HOUR))).toEqual({
      remaining: 20,
      limit: 20,
      resetsAt: null,
      fullAt: null,
    });
  });

  it('leaves the afternoon player most of a battery the next morning', () => {
    // 20 spent between 13:00 and 13:15.
    const spent = Array.from({ length: 20 }, (_, i) => at(Math.round((i * 15 * MINUTE) / 19)));
    expect(spent[19]).toEqual(new Date('2026-12-09T13:15:00Z'));

    // Just after: a quarter of an hour's refill, so nothing whole, the next at 14:00.
    expect(batteryMsAt(spent, spent[19])).toBe(15 * MINUTE);
    expect(batteryAt(spent, spent[19])).toEqual({
      remaining: 0,
      limit: 20,
      resetsAt: new Date('2026-12-09T14:00:00Z'),
      fullAt: new Date('2026-12-10T09:00:00Z'),
    });

    // 08:43 the next day: 19 h 43 min of refill, so 19 points, full at 09:00.
    const morning = new Date('2026-12-10T08:43:00Z');
    expect(batteryMsAt(spent, morning)).toBe(19 * HOUR + 43 * MINUTE);
    expect(batteryAt(spent, morning)).toEqual({
      remaining: 19,
      limit: 20,
      resetsAt: new Date('2026-12-10T09:00:00Z'),
      fullAt: new Date('2026-12-10T09:00:00Z'),
    });
  });

  it('never refills past the cap', () => {
    // Full long before these were spent: the idle time before them adds nothing.
    const spent = [at(10 * HOUR), at(10 * HOUR)];
    expect(batteryMsAt(spent, at(10 * HOUR))).toBe(18 * POINT_MS);
    expect(batteryAt([at(-30 * HOUR)], T).remaining).toBe(20);
  });

  it('counts whole points only, and says exactly when the next one and the last one come', () => {
    const now = at(90 * MINUTE);
    expect(batteryMsAt(burst(3, T), now)).toBe(18 * HOUR + 30 * MINUTE);
    expect(batteryAt(burst(3, T), now)).toEqual({
      remaining: 18,
      limit: 20,
      resetsAt: at(2 * HOUR),
      fullAt: at(3 * HOUR),
    });
  });

  it('refills between spends, never past the cap', () => {
    // 10 at 13:00, then 10 more at 15:00: 10 + 2 back, less 10.
    const spent = [...burst(10, T), ...burst(10, at(2 * HOUR))];
    expect(batteryAt(spent, at(2 * HOUR))).toMatchObject({
      remaining: 2,
      resetsAt: at(3 * HOUR),
      fullAt: at(20 * HOUR),
    });
  });

  it('keeps a concurrent overshoot as debt, showing 0 until it is repaid', () => {
    const spent = burst(21, T);
    expect(batteryMsAt(spent, T)).toBe(-POINT_MS);
    expect(batteryAt(spent, T)).toEqual({
      remaining: 0,
      limit: 20,
      resetsAt: at(2 * HOUR),
      fullAt: at(21 * HOUR),
    });
    expect(batteryAt(spent, at(HOUR))).toMatchObject({ remaining: 0, resetsAt: at(2 * HOUR) });
    expect(batteryAt(spent, at(2 * HOUR)).remaining).toBe(1);
  });

  it('ignores spends from before the lookback', () => {
    // A debt this deep would still be owed 49 hours on; outside the lookback it isn't counted.
    const old = burst(100, at(-ENERGY_LOOKBACK_MS - HOUR));
    expect(batteryAt(old, T).remaining).toBe(20);
    expect(batteryAt([...old, T], T).remaining).toBe(19);
  });

  it('takes the order of the spends as it comes', () => {
    const spent = [at(2 * HOUR), ...burst(10, T), ...burst(9, at(2 * HOUR))];
    expect(batteryAt(spent, at(2 * HOUR)).remaining).toBe(2);
  });

  it('counts a spend written while it was read as spent now', () => {
    expect(batteryAt([at(MINUTE)], T)).toMatchObject({ remaining: 19, resetsAt: at(HOUR) });
  });
});

describe('nextPointAfter (the push sweep\'s "battery back")', () => {
  it('is null when the battery held a whole point after the last turn', () => {
    expect(nextPointAfter(burst(19, T), T)).toBeNull();
    expect(nextPointAfter([], T)).toBeNull();
  });

  it('is when the first whole point comes back after running out', () => {
    expect(nextPointAfter(burst(20, T), T)).toEqual(at(HOUR));
    const spread = Array.from({ length: 20 }, (_, i) => at(i * MINUTE));
    // 19 minutes of refill by the last, so 41 minutes to go.
    expect(nextPointAfter(spread, at(19 * MINUTE))).toEqual(at(HOUR));
  });

  it('waits out a debt first', () => {
    expect(nextPointAfter(burst(21, T), T)).toEqual(at(2 * HOUR));
  });
});
