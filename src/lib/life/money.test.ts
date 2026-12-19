import { describe, expect, it } from 'vitest';
import { MONEY_STEP_CENTS, centsPerStep, maxBankCents, moneyMove, stepForCents } from './money';

const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0);

describe('what a step of the money bar is worth', () => {
  it('is tens of dollars at 16 and hundreds or thousands for an adult', () => {
    expect(MONEY_STEP_CENTS).toHaveLength(6);
    expect(centsPerStep(1)).toBeGreaterThanOrEqual(1_000);
    expect(centsPerStep(1) * 5).toBeLessThan(10_000);
    for (let stage = 2; stage <= 6; stage++) {
      expect(centsPerStep(stage)).toBeGreaterThanOrEqual(10_000);
      expect(centsPerStep(stage) * 5).toBeLessThanOrEqual(1_000_000);
    }
    // A stage that isn't one reads as the first.
    expect(centsPerStep(0)).toBe(centsPerStep(1));
    expect(maxBankCents(3)).toBe(centsPerStep(3) * 5);
  });

  it('turns money a bank beat moved into a step the same way round, at least one and at most five', () => {
    expect(stepForCents(0, 2)).toBe(0);
    expect(stepForCents(1, 4)).toBe(1);
    expect(stepForCents(-650, 4)).toBe(-1);
    expect(stepForCents(centsPerStep(2) * 3, 2)).toBe(3);
    expect(stepForCents(-centsPerStep(2) * 40, 2)).toBe(-5);
  });
});

describe('the bank and the money bar never disagree', () => {
  it('writes one entry for every step the bar takes, the same way round', () => {
    for (let stage = 1; stage <= 6; stage++) {
      for (let step = -5; step <= 5; step++) {
        for (const barBefore of [0, 3, 50, 97, 100]) {
          const move = moneyMove({
            stage,
            step,
            barBefore,
            bankCents: 0,
            balanceCents: 10_000_000,
          });
          expect(move.step).toBe(step);
          const moved = Math.max(0, Math.min(100, barBefore + step)) - barBefore;
          if (moved !== 0) {
            expect(move.entryCents).not.toBeNull();
            expect(sign(move.entryCents!)).toBe(sign(moved));
          }
          if (move.entryCents !== null) expect(sign(move.entryCents)).toBe(sign(step));
        }
      }
    }
    expect(moneyMove({ stage: 2, step: 2, barBefore: 50, bankCents: 0, balanceCents: 0 })).toEqual({
      step: 2,
      entryCents: 2 * centsPerStep(2),
    });
  });

  it('writes nothing when the bar had nowhere to go up, and nothing for no step', () => {
    expect(
      moneyMove({ stage: 3, step: 4, barBefore: 100, bankCents: 0, balanceCents: 500 })
    ).toEqual({ step: 4, entryCents: null });
    expect(
      moneyMove({ stage: 3, step: 0, barBefore: 40, bankCents: 0, balanceCents: 500 })
    ).toEqual({ step: 0, entryCents: null });
  });

  it('lets a bank beat decide the step: the surface is the entry, so none is added', () => {
    const paid = moneyMove({
      stage: 2,
      step: 3,
      barBefore: 50,
      bankCents: -40_000,
      balanceCents: 90_000,
    });
    expect(paid).toEqual({ step: stepForCents(-40_000, 2), entryCents: null });
    expect(paid.step).toBeLessThan(0);
    const got = moneyMove({ stage: 1, step: -2, barBefore: 50, bankCents: 2_000, balanceCents: 0 });
    expect(got).toEqual({ step: 1, entryCents: null });
  });

  it('never takes the balance below zero while the bar is above it', () => {
    const move = moneyMove({
      stage: 4,
      step: -2,
      barBefore: 60,
      bankCents: 0,
      balanceCents: 30_000,
    });
    expect(move).toEqual({ step: -2, entryCents: -30_000 });
    // Nothing left to take, and the bar still above zero: no entry.
    expect(
      moneyMove({ stage: 4, step: -2, barBefore: 60, bankCents: 0, balanceCents: -5 }).entryCents
    ).toBeNull();
  });

  it('overdraws only when the bar is at zero: the whole step is owed', () => {
    const per = centsPerStep(2);
    // Lands on zero: all five steps are charged, though the bar had two to give.
    expect(
      moneyMove({ stage: 2, step: -5, barBefore: 2, bankCents: 0, balanceCents: 10_000 })
    ).toEqual({ step: -5, entryCents: -5 * per });
    // Already at zero: the bar can't move, the debt still lands.
    expect(
      moneyMove({ stage: 2, step: -3, barBefore: 0, bankCents: 0, balanceCents: -20_000 })
    ).toEqual({ step: -3, entryCents: -3 * per });
  });
});
