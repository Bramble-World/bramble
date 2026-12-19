import { clampStat, clampStatStep, MAX_STAT_STEP, statCells } from './your-life';

/**
 * The bank and the money bar (the life game, unit B2b): the one place that
 * says what a step of the money bar is in dollars, and what a decision does
 * to both, so the two never disagree about which way money went. Pure.
 *
 * - An outcome that moves the money bar writes one entry in the life's tab
 *   account, the same way round, worth the step times the stage's scale.
 * - A bank beat that moved money (received, sent, a purchase, a request that
 *   was paid) is its own entry already, so it decides the step instead: the
 *   bar moves the way the money did, by at least one and at most five.
 * - The balance is below zero only while the bar shows no cells, and never
 *   below a floor (`overdraftFloorCents`). When the bar comes back off zero
 *   the debt is cleared with it: the credit is made big enough to bring the
 *   account to zero, as one entry.
 * - Overdrawn, the bank still works: what can be spent is whatever is left
 *   down to the floor (`spendableCents`), which is what a bank beat's money
 *   out is fitted to when it is written.
 */

/**
 * What one step of the money bar is worth in each stage, in cents. A step is
 * 1 to 5, so at 16–17 a decision moves $15 to $75; at 18–24, $150 to $750;
 * at 25–34, $400 to $2,000; at 35–49, $1,000 to $5,000; at 50–64, $1,500 to
 * $7,500; at 65 on, $1,000 to $5,000.
 */
export const MONEY_STEP_CENTS: readonly number[] = [
  1_500, 15_000, 40_000, 100_000, 150_000, 100_000,
];

/** A step's worth in this stage. A stage that isn't one reads as the first. */
export function centsPerStep(stage: number): number {
  return MONEY_STEP_CENTS[stage - 1] ?? MONEY_STEP_CENTS[0];
}

/** The most one bank beat may move in this stage: five steps' worth. */
export function maxBankCents(stage: number): number {
  return centsPerStep(stage) * MAX_STAT_STEP;
}

/**
 * The step money moved by a bank beat is: the same way round, at least one
 * (any money that moved moves the bar) and at most five. Zero for none.
 */
export function stepForCents(cents: number, stage: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  const size = Math.min(
    MAX_STAT_STEP,
    Math.max(1, Math.round(Math.abs(cents) / centsPerStep(stage)))
  );
  return cents > 0 ? size : -size;
}

/**
 * How far under zero a life's account may go, in steps of the stage's scale:
 * three, so $45 at 16–17, $450 at 18–24, $1,200, $3,000, $4,500, and $3,000
 * from 65. Being broke is a state the game shows, not a number that grows.
 */
export const OVERDRAFT_STEPS = 3;

/** The lowest the balance may be taken to in this stage (negative). */
export function overdraftFloorCents(stage: number): number {
  return -OVERDRAFT_STEPS * centsPerStep(stage);
}

/**
 * What the account can pay out now: what it holds, and, while the money bar
 * shows no cells, whatever is left down to the floor. What a bank beat's
 * money out is written no bigger than.
 */
export function spendableCents(input: {
  stage: number;
  bar: number;
  balanceCents: number;
}): number {
  const least = statCells(input.bar) === 0 ? overdraftFloorCents(input.stage) : 0;
  return Math.max(0, input.balanceCents - least);
}

/**
 * What a decision's outcome does to the money bar and the bank.
 *
 * `step` is the outcome's own money step; `bankCents` what a bank surface on
 * the beat moved, signed (0 for none, a request that wasn't paid included);
 * `barBefore` the bar as it stands; `balanceCents` the account as it stands,
 * the bank surface's own money already in it (the ledger counts a surface
 * from the moment it is written or paid); `maxStep` the most the roll's tier
 * lets a bar move (3 on an ordinary outcome), five when absent.
 *
 * Returns the step the bar is to take, and the entry to write in the ledger,
 * signed, or null for none.
 *
 * - A bank beat's money decides the step (its way round, sized for the
 *   stage) and its surface is its entry.
 * - Otherwise the entry is what the bar moves by, times the stage's scale:
 *   nothing when it had nowhere to go up; the whole step when it ends on
 *   zero. Money out takes no more than the account holds while the bar shows
 *   cells, and no more than is left down to the floor when it shows none.
 * - Then the rule that makes an overdraft a state and not a ratchet: if the
 *   bar ends showing cells and the account would still be under zero, the
 *   entry is raised by what is owed (`clearsDebt`). On a bank beat that is
 *   the one entry written beside the surface.
 */
export function moneyMove(input: {
  stage: number;
  step: number;
  barBefore: number;
  bankCents: number;
  balanceCents: number;
  maxStep?: number;
}): { step: number; entryCents: number | null; clearsDebt: boolean } {
  const most = Math.max(1, Math.min(MAX_STAT_STEP, input.maxStep ?? MAX_STAT_STEP));
  const onBank = input.bankCents !== 0;
  const asked = onBank ? stepForCents(input.bankCents, input.stage) : clampStatStep(input.step);
  const step = Math.max(-most, Math.min(most, asked));
  if (step === 0) return { step: 0, entryCents: null, clearsDebt: false };

  const after = clampStat(input.barBefore + step);
  const empty = statCells(after) === 0;
  const scale = centsPerStep(input.stage);
  let balance = input.balanceCents;
  let entry = 0;
  if (!onBank) {
    if (step > 0) {
      entry = (after - input.barBefore) * scale;
    } else {
      const owed = (after === 0 ? -step : input.barBefore - after) * scale;
      const least = empty ? overdraftFloorCents(input.stage) : 0;
      entry = -Math.min(owed, Math.max(0, balance - least));
    }
    balance += entry;
  }
  // Off zero, nothing is owed.
  const clearsDebt = !empty && balance < 0;
  if (clearsDebt) entry -= balance;
  return { step, entryCents: entry === 0 ? null : entry, clearsDebt };
}
