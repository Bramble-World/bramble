import { clampStat, clampStatStep, MAX_STAT_STEP } from './your-life';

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
 * - The balance only goes below zero when the bar is at zero: while the bar
 *   is above it, a debit takes no more than the account holds.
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
 * What a decision's outcome does to the money bar and the bank.
 *
 * `step` is the outcome's own money step (already fitted to the roll);
 * `bankCents` what a bank surface on the beat moved, signed (0 for none, a
 * request that wasn't paid included); `barBefore` the bar as it stands;
 * `balanceCents` the account before this.
 *
 * Returns the step the bar is to take, and the entry to write in the ledger,
 * signed, or null for none. A bank beat's money decides the step and adds no
 * entry (its surface is the entry). Otherwise the entry is what the bar
 * really moves by, times the stage's scale: nothing when it had nowhere to go
 * up; the whole step when it ends on zero (the rest is owed: the overdraft);
 * and while the bar stays above zero, never more than the account holds.
 */
export function moneyMove(input: {
  stage: number;
  step: number;
  barBefore: number;
  bankCents: number;
  balanceCents: number;
}): { step: number; entryCents: number | null } {
  if (input.bankCents !== 0) {
    return { step: stepForCents(input.bankCents, input.stage), entryCents: null };
  }
  const step = clampStatStep(input.step);
  if (step === 0) return { step: 0, entryCents: null };
  const after = clampStat(input.barBefore + step);
  const moved = after - input.barBefore;
  const steps = step < 0 && after === 0 ? step : moved;
  let cents = steps * centsPerStep(input.stage);
  if (cents < 0 && after > 0) cents = -Math.min(-cents, Math.max(0, input.balanceCents));
  return { step, entryCents: cents === 0 ? null : cents };
}
