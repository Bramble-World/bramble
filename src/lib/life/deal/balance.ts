import type { Money } from './types';

/**
 * What a life's bank account (tab, the phone's bank) opens with, from the
 * money background dealt and the money bar it led to. The one place the two
 * are tied: a broke life opens with a few dollars, a comfortable one with
 * about what every story-game player starts with ($241.60), a rich one with
 * thousands.
 *
 * Pure, and kept on the sheet once dealt (`LifeSheet.startingBalanceCents`),
 * so retuning this never moves a life already dealt. The ledger it opens
 * (`src/lib/phone/tab/ledger.ts`) never goes below $0, so no life starts in
 * the red: broke is close to nothing, not owing.
 */

/**
 * Money bar → dollars, straight lines between these points. The bar is the
 * authority (the background moves it most, and where and who you live with
 * move it too), so the balance can never disagree with the bar.
 */
const ANCHORS: ReadonlyArray<readonly [bar: number, dollars: number]> = [
  [0, 0],
  [10, 4],
  [25, 35],
  [50, 240],
  [70, 900],
  [85, 3200],
  [100, 12000],
];

/** How far the roll moves the balance either way, so two like lives don't open on the same number. */
const SPREAD = 0.12;

/**
 * The most a background that isn't cash in hand opens with, whatever the bar
 * says: a name with no money behind it, or money locked away, is still an
 * empty account.
 */
const CAPPED: Readonly<Record<string, number>> = {
  'old-name-no-cash': 60_00,
  'lost-it-all': 40_00,
  'locked-trust-fund': 25_00,
  'land-rich-cash-poor': 45_00,
};

function dollarsAt(bar: number): number {
  const at = Math.max(0, Math.min(100, bar));
  for (let i = 1; i < ANCHORS.length; i++) {
    const [fromBar, from] = ANCHORS[i - 1];
    const [toBar, to] = ANCHORS[i];
    if (at <= toBar) return from + ((to - from) * (at - fromBar)) / (toBar - fromBar);
  }
  return ANCHORS[ANCHORS.length - 1][1];
}

/**
 * The opening balance in cents: never negative, a whole number. `roll` is one
 * number in [0, 1) from the draw's own seed (0.5 moves nothing), so the same
 * seed deals the same balance.
 */
export function startingBalanceCents(
  money: Pick<Money, 'id'>,
  moneyBar: number,
  roll: number = 0.5
): number {
  const spread = 1 + (Math.max(0, Math.min(1, roll)) * 2 - 1) * SPREAD;
  const cents = Math.round(dollarsAt(moneyBar) * 100 * spread);
  const cap = CAPPED[money.id];
  return Math.max(0, cap === undefined ? cents : Math.min(cents, cap));
}
