import { describe, expect, it } from 'vitest';
import {
  MONEY_STEP_CENTS,
  OVERDRAFT_STEPS,
  centsPerStep,
  maxBankCents,
  moneyMove,
  overdraftFloorCents,
  spendableCents,
  stepForCents,
} from './money';
import { clampStat, statCells } from './your-life';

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
    expect(
      moneyMove({ stage: 2, step: 2, barBefore: 50, bankCents: 0, balanceCents: 0 })
    ).toMatchObject({
      step: 2,
      entryCents: 2 * centsPerStep(2),
    });
  });

  it('writes nothing when the bar had nowhere to go up, and nothing for no step', () => {
    expect(
      moneyMove({ stage: 3, step: 4, barBefore: 100, bankCents: 0, balanceCents: 500 })
    ).toMatchObject({ step: 4, entryCents: null });
    expect(
      moneyMove({ stage: 3, step: 0, barBefore: 40, bankCents: 0, balanceCents: 500 })
    ).toMatchObject({ step: 0, entryCents: null });
  });

  it('lets a bank beat decide the step: the surface is the entry, so none is added', () => {
    const paid = moneyMove({
      stage: 2,
      step: 3,
      barBefore: 50,
      bankCents: -40_000,
      balanceCents: 90_000,
    });
    expect(paid).toMatchObject({ step: stepForCents(-40_000, 2), entryCents: null });
    expect(paid.step).toBeLessThan(0);
    const got = moneyMove({ stage: 1, step: -2, barBefore: 50, bankCents: 2_000, balanceCents: 0 });
    expect(got).toMatchObject({ step: 1, entryCents: null });
  });

  it('never takes the balance below zero while the bar is above it', () => {
    const move = moneyMove({
      stage: 4,
      step: -2,
      barBefore: 60,
      bankCents: 0,
      balanceCents: 30_000,
    });
    expect(move).toMatchObject({ step: -2, entryCents: -30_000 });
    // Nothing left to take, and the bar still above zero: no entry.
    expect(
      moneyMove({ stage: 4, step: -2, barBefore: 60, bankCents: 0, balanceCents: 0 }).entryCents
    ).toBeNull();
    // An account that is somehow under zero with cells on the bar is put right.
    expect(
      moneyMove({ stage: 4, step: -2, barBefore: 60, bankCents: 0, balanceCents: -5 })
    ).toEqual({ step: -2, entryCents: 5, clearsDebt: true });
  });

  it('overdraws only when the bar is at zero, and only down to the floor', () => {
    const per = centsPerStep(2);
    // Lands on zero with room to spare: all five steps are charged, though
    // the bar had two to give.
    expect(
      moneyMove({ stage: 2, step: -5, barBefore: 2, bankCents: 0, balanceCents: 40_000 })
    ).toEqual({ step: -5, entryCents: -5 * per, clearsDebt: false });
    // Without the room: as much as takes it to the floor.
    expect(
      moneyMove({ stage: 2, step: -5, barBefore: 2, bankCents: 0, balanceCents: 10_000 })
    ).toEqual({ step: -5, entryCents: overdraftFloorCents(2) - 10_000, clearsDebt: false });
    // Already at zero: the bar can't move, the debt still lands, to the floor.
    expect(
      moneyMove({ stage: 2, step: -3, barBefore: 0, bankCents: 0, balanceCents: -20_000 })
    ).toEqual({ step: -3, entryCents: overdraftFloorCents(2) + 20_000, clearsDebt: false });
  });
});

describe('an overdraft is bounded, and ends when the bar comes off zero', () => {
  it('has a floor per stage: a few steps of that stage, never more', () => {
    for (let stage = 1; stage <= 6; stage++) {
      expect(overdraftFloorCents(stage)).toBe(-OVERDRAFT_STEPS * centsPerStep(stage));
    }
    expect(OVERDRAFT_STEPS).toBeGreaterThanOrEqual(1);
    expect(OVERDRAFT_STEPS).toBeLessThanOrEqual(5);
  });

  it('stops at the floor however many disasters land: five at stage 4 from $500', () => {
    let balance = 50_000;
    const entries: Array<number | null> = [];
    for (let i = 0; i < 5; i++) {
      const move = moneyMove({
        stage: 4,
        step: -5,
        barBefore: 0,
        bankCents: 0,
        balanceCents: balance,
      });
      entries.push(move.entryCents);
      balance += move.entryCents ?? 0;
    }
    expect(balance).toBe(overdraftFloorCents(4));
    // The first takes it to the floor; the rest have nothing left to take.
    expect(entries).toEqual([overdraftFloorCents(4) - 50_000, null, null, null, null]);
  });

  it('clears the debt in one entry when the bar rises off zero', () => {
    // Bar 4 (no cells) to 5 (one cell), owing $3,000 at stage 4: one credit,
    // big enough to bring the account back to zero.
    const move = moneyMove({
      stage: 4,
      step: 1,
      barBefore: 4,
      bankCents: 0,
      balanceCents: -300_000,
    });
    expect(move).toEqual({ step: 1, entryCents: 300_000, clearsDebt: true });
    // A credit that covers the debt by itself is just the credit.
    expect(
      moneyMove({ stage: 4, step: 5, barBefore: 0, bankCents: 0, balanceCents: -300_000 })
    ).toEqual({ step: 5, entryCents: 500_000, clearsDebt: false });
    // Still no cells: still owing, less.
    expect(
      moneyMove({ stage: 4, step: 1, barBefore: 0, bankCents: 0, balanceCents: -300_000 })
    ).toEqual({ step: 1, entryCents: 100_000, clearsDebt: false });
    // Money received on a bank beat that lifts the bar but not the debt: the
    // surface is its own entry, and one more clears what is left.
    expect(
      moneyMove({ stage: 4, step: 0, barBefore: 4, bankCents: 100_000, balanceCents: -200_000 })
    ).toEqual({ step: 1, entryCents: 200_000, clearsDebt: true });
  });

  it('keeps the bank working while overdrawn: there is something to spend down to the floor', () => {
    expect(spendableCents({ stage: 4, bar: 0, balanceCents: -100_000 })).toBe(200_000);
    expect(spendableCents({ stage: 4, bar: 3, balanceCents: 40_000 })).toBe(340_000);
    expect(spendableCents({ stage: 4, bar: 0, balanceCents: overdraftFloorCents(4) })).toBe(0);
    // With anything on the bar, only what the account holds.
    expect(spendableCents({ stage: 4, bar: 50, balanceCents: 70_000 })).toBe(70_000);
    expect(spendableCents({ stage: 4, bar: 50, balanceCents: 0 })).toBe(0);
  });

  it('caps the step a tier allows, for the bank\u2019s money too', () => {
    expect(
      moneyMove({
        stage: 2,
        step: 0,
        barBefore: 50,
        bankCents: 75_000,
        balanceCents: 0,
        maxStep: 3,
      }).step
    ).toBe(3);
    expect(
      moneyMove({
        stage: 2,
        step: -5,
        barBefore: 50,
        bankCents: 0,
        balanceCents: 900_000,
        maxStep: 3,
      })
    ).toEqual({ step: -3, entryCents: -3 * centsPerStep(2), clearsDebt: false });
  });

  it('leaves a balance under a floor that shrank alone: no forced entry, and nothing more is owed', () => {
    // Stage 5's floor is deeper than stage 6's.
    expect(overdraftFloorCents(5)).toBeLessThan(overdraftFloorCents(6));
    const at = overdraftFloorCents(5);
    const still = moneyMove({ stage: 6, step: -4, barBefore: 0, bankCents: 0, balanceCents: at });
    expect(still).toEqual({ step: -4, entryCents: null, clearsDebt: false });
    expect(spendableCents({ stage: 6, bar: 0, balanceCents: at })).toBe(0);
    // A step that does nothing to the bar and takes nothing writes nothing.
    expect(
      moneyMove({ stage: 6, step: 0, barBefore: 0, bankCents: 0, balanceCents: at }).entryCents
    ).toBeNull();
  });

  it('holds over long random lives: same direction, negative only with no cells, no debit takes it under the floor in force', () => {
    // A small seeded generator: the same sequences every run.
    let seed = 20261219;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0);
    let shrank = 0;
    let debits = 0;
    for (let life = 0; life < 120; life++) {
      let stage = 1;
      let bar = int(0, 100);
      let balance = int(0, 30_000);
      for (let beat = 0; beat < 200; beat++) {
        if (stage < 6 && rand() < 0.03) stage += 1;
        // The floor in force for anything written on this beat.
        const floor = overdraftFloorCents(stage);
        if (balance < floor) shrank += 1;
        const maxStep = rand() < 0.5 ? 3 : undefined;
        let bankCents = 0;
        if (rand() < 0.35) {
          const amount = int(1, maxBankCents(stage));
          if (rand() < 0.5) bankCents = amount;
          else {
            // As the server writes it: never more than can be spent.
            const fitted = Math.min(amount, spendableCents({ stage, bar, balanceCents: balance }));
            bankCents = -fitted;
          }
        }
        // Mostly at the bottom of the bar, where the floor is what matters.
        const step = rand() < 0.5 ? int(-5, 0) : int(-5, 5);
        const before = balance;
        // The surface's money is in the account before the outcome is worked out.
        balance += bankCents;
        // Every debit written is checked where it is written: the surface's...
        if (bankCents < 0) {
          debits += 1;
          expect(balance, `life ${life} beat ${beat} surface`).toBeGreaterThanOrEqual(floor);
        }
        const move = moneyMove({
          stage,
          step,
          barBefore: bar,
          bankCents,
          balanceCents: balance,
          maxStep,
        });
        bar = clampStat(bar + move.step);
        balance += move.entryCents ?? 0;
        const where = `life ${life} beat ${beat} stage ${stage}`;
        if (bankCents !== 0) {
          expect(sign(move.step), where).toBe(sign(bankCents));
          // The only entry beside the surface is a credit that clears a debt.
          if (move.entryCents !== null) {
            expect(move.entryCents, where).toBeGreaterThan(0);
            expect(move.clearsDebt, where).toBe(true);
          }
        } else if (move.entryCents !== null) {
          expect(sign(move.entryCents), where).toBe(sign(move.step));
        }
        expect(Math.abs(move.step), where).toBeLessThanOrEqual(maxStep ?? 5);
        if (balance < 0) expect(statCells(bar), where).toBe(0);
        // ...and the outcome's own entry. A balance already under the floor
        // (it shrank) is never debited at all, so this holds without exception.
        if ((move.entryCents ?? 0) < 0) {
          debits += 1;
          expect(balance, where).toBeGreaterThanOrEqual(floor);
        }
        // And nothing but a debit ever lowers the balance.
        if (balance < before) expect(bankCents < 0 || (move.entryCents ?? 0) < 0, where).toBe(true);
      }
    }
    // The case the floor shrinking makes is really in the run, and so are debits.
    expect(shrank).toBeGreaterThan(0);
    expect(debits).toBeGreaterThan(1000);
  }, 30_000);
});
