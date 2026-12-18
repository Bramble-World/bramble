import { describe, expect, it } from 'vitest';
import { STARTING_BALANCE_CENTS } from '@/lib/phone/tab/ledger';
import { startingBalanceCents } from './balance';
import { START_MAX, START_MIN, drawLife } from './draw';
import { MONEY } from './ingredients';

const plain = { id: 'getting-by' };

describe('startingBalanceCents', () => {
  it('rises with the money bar, and is never negative or a fraction of a cent', () => {
    let last = -1;
    for (let bar = 0; bar <= 100; bar++) {
      const cents = startingBalanceCents(plain, bar);
      expect(Number.isInteger(cents)).toBe(true);
      expect(cents).toBeGreaterThanOrEqual(0);
      expect(cents).toBeGreaterThanOrEqual(last);
      last = cents;
    }
  });

  it('opens a broke life near nothing, a middling one near the usual, a rich one high', () => {
    expect(startingBalanceCents(plain, START_MIN)).toBeLessThan(10_00);
    expect(startingBalanceCents(plain, 20)).toBeLessThan(40_00);
    const middle = startingBalanceCents(plain, 50);
    expect(Math.abs(middle - STARTING_BALANCE_CENTS)).toBeLessThan(5_00);
    expect(startingBalanceCents(plain, 80)).toBeGreaterThan(1500_00);
    expect(startingBalanceCents(plain, START_MAX)).toBeGreaterThan(5000_00);
  });

  it('moves a little with the roll, the same way every time', () => {
    const low = startingBalanceCents(plain, 50, 0);
    const high = startingBalanceCents(plain, 50, 0.999);
    expect(low).toBeLessThan(startingBalanceCents(plain, 50));
    expect(high).toBeGreaterThan(startingBalanceCents(plain, 50));
    expect(high / low).toBeLessThan(1.3);
    expect(startingBalanceCents(plain, 50, 0.3)).toBe(startingBalanceCents(plain, 50, 0.3));
  });

  it('keeps an account empty where the money is not cash in hand, whatever the bar', () => {
    for (const id of [
      'old-name-no-cash',
      'lost-it-all',
      'locked-trust-fund',
      'land-rich-cash-poor',
    ]) {
      expect(MONEY.some((m) => m.id === id)).toBe(true);
      expect(startingBalanceCents({ id }, 90)).toBeLessThanOrEqual(60_00);
    }
  });

  it('is dealt with every life, from its own money and bar, and the same from the same seed', () => {
    for (let seed = 1; seed < 3000; seed += 7) {
      const draw = drawLife(seed);
      expect(draw.startingBalanceCents).toBe(drawLife(seed).startingBalanceCents);
      const [low, high] = [0, 0.9999].map((roll) =>
        startingBalanceCents(draw.money, draw.bars.money, roll)
      );
      expect(draw.startingBalanceCents).toBeGreaterThanOrEqual(low);
      expect(draw.startingBalanceCents).toBeLessThanOrEqual(high);
    }
    const dealt = (id: string) =>
      Array.from({ length: 4000 }, (_, i) => drawLife(i * 31 + 5)).filter((d) => d.money.id === id);
    const broke = dealt('scraping-by');
    const rich = dealt('rich-and-cold');
    expect(broke.length * rich.length).toBeGreaterThan(0);
    const most = Math.max(...broke.map((d) => d.startingBalanceCents));
    const least = Math.min(...rich.map((d) => d.startingBalanceCents));
    expect(most).toBeLessThan(least);
  });
});
