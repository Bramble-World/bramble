import { describe, expect, it } from 'vitest';
import { STARTING_BALANCE_CENTS, fitToBalance, tabLedger, type TabBeat } from './ledger';
import { tabActsFor, tabActFits } from './acts';
import { readAct } from '../acts';
import { BANK_TYPE, type BankPayload } from '@/lib/surfaces/bank.surface';
import type { NewTurnSurface, ResolvedBankTransaction } from '@/lib/surfaces';

const nessa = { id: 'p-nessa', name: 'Nessa', isSelf: false };

function surface(
  kind: ResolvedBankTransaction['kind'],
  amountCents: number
): ResolvedBankTransaction {
  return {
    type: 'bank_transaction',
    kind,
    person: kind === 'purchase' ? null : nessa,
    merchant: kind === 'purchase' ? 'corner deli' : null,
    amountCents,
    note: '🍕 pizza night',
    what: null,
    eventLabel: null,
    planId: null,
    clockTime: null,
    dateLabel: null,
  };
}

let n = 0;
function beat(
  kind: ResolvedBankTransaction['kind'],
  amountCents: number,
  over: Partial<TabBeat> = {}
): TabBeat {
  n += 1;
  return {
    surfaceId: `s${n}`,
    position: 0,
    turnId: `t${n}`,
    sessionId: 'sess',
    storylineId: 'story',
    turnOrder: n,
    writtenAt: new Date(Date.UTC(2026, 11, 1, 0, n)),
    answeredAt: null,
    pickedAct: null,
    surface: surface(kind, amountCents),
    ...over,
  };
}
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));

describe('the tab ledger', () => {
  it('starts every player at a fixed, plausible balance', () => {
    expect(tabLedger([])).toEqual({ balanceCents: STARTING_BALANCE_CENTS, entries: [] });
    expect(STARTING_BALANCE_CENTS).toBeGreaterThan(23_000);
    expect(STARTING_BALANCE_CENTS).toBeLessThan(25_000);
  });

  it("opens a dealt life's account at what its sheet dealt, never below $0", () => {
    expect(tabLedger([], { openingCents: 412 }).balanceCents).toBe(412);
    expect(tabLedger([], { openingCents: -500 }).balanceCents).toBe(0);
    const { balanceCents, entries } = tabLedger([beat('purchase', 1000), beat('received', 300)], {
      openingCents: 412,
    });
    // The purchase takes only what a broke life has; what comes in still counts.
    expect(entries.map((e) => e.changeCents)).toEqual([-412, 300]);
    expect(balanceCents).toBe(300);
  });

  it('moves money in and out, newest last', () => {
    const { balanceCents, entries } = tabLedger([
      beat('received', 2000),
      beat('sent', 1200),
      beat('purchase', 650),
    ]);
    expect(balanceCents).toBe(STARTING_BALANCE_CENTS + 2000 - 1200 - 650);
    expect(entries.map((e) => [e.kind, e.status, e.changeCents])).toEqual([
      ['received', 'paid', 2000],
      ['sent', 'paid', -1200],
      ['purchase', 'paid', -650],
    ]);
  });

  it('keeps a request open until its beat is answered, then paid or declined by the pick', () => {
    const open = beat('request', 1800);
    const paid = beat('request', 1800, {
      answeredAt: at(30),
      pickedAct: { type: 'bank_pay', surface: 0 },
    });
    const declined = beat('request', 1800, {
      answeredAt: at(31),
      pickedAct: { type: 'bank_decline', surface: 0 },
    });
    const ignored = beat('request', 1800, { answeredAt: at(32), pickedAct: null });
    const { balanceCents, entries } = tabLedger([open, paid, declined, ignored]);
    expect(entries.map((e) => [e.status, e.changeCents, e.settledAt])).toEqual([
      ['open', null, null],
      ['paid', -1800, at(30)],
      ['declined', null, at(31)],
      ['declined', null, at(32)],
    ]);
    expect(balanceCents).toBe(STARTING_BALANCE_CENTS - 1800);
  });

  it('pays only the surface the act points at', () => {
    const other = beat('request', 1800, {
      position: 1,
      answeredAt: at(30),
      pickedAct: { type: 'bank_pay', surface: 0 },
    });
    expect(tabLedger([other]).entries[0].status).toBe('declined');
  });

  it('never goes below $0, whatever order the money moved in', () => {
    const { balanceCents, entries } = tabLedger([
      beat('purchase', 10_000),
      beat('purchase', 10_000),
      beat('purchase', 10_000),
      beat('request', 5000, {
        answeredAt: at(50),
        pickedAct: { type: 'bank_pay', surface: 0 },
      }),
    ]);
    expect(balanceCents).toBe(0);
    expect(entries.map((e) => e.changeCents)).toEqual([
      -10_000,
      -10_000,
      -(STARTING_BALANCE_CENTS - 20_000),
      0,
    ]);
  });

  it('moves a paid request when it was paid, not when it arrived', () => {
    // Asked first, paid after a purchase that took nearly everything.
    const asked = beat('request', 5000, {
      writtenAt: at(1),
      answeredAt: at(10),
      pickedAct: { type: 'bank_pay', surface: 0 },
    });
    const bought = beat('purchase', STARTING_BALANCE_CENTS - 1000, { writtenAt: at(5) });
    const { balanceCents, entries } = tabLedger([asked, bought]);
    expect(entries[0].changeCents).toBe(-1000);
    expect(balanceCents).toBe(0);
  });

  it('is the same however often it is read: answering twice cannot pay twice', () => {
    const paid = beat('request', 1800, {
      answeredAt: at(30),
      pickedAct: { type: 'bank_pay', surface: 0 },
    });
    expect(tabLedger([paid])).toEqual(tabLedger([paid]));
  });
});

const stored = (kind: BankPayload['kind'], amountCents: number): NewTurnSurface => ({
  type: BANK_TYPE,
  version: 1,
  payload: {
    kind,
    characterId: kind === 'purchase' ? null : 'c-nessa',
    personId: kind === 'purchase' ? null : 'p-nessa',
    merchant: kind === 'purchase' ? 'corner deli' : null,
    amountCents,
    note: '🍕 pizza night',
    what: null,
    eventLabel: null,
    planId: null,
    clockTime: null,
    dateLabel: null,
  } satisfies BankPayload,
});
const cents = (s: NewTurnSurface[]) => s.map((x) => (x.payload as BankPayload).amountCents);

describe("a life's account and its outcomes", () => {
  const outcome = (cents: number, minute: number, reason: string | null = 'rent') => ({
    turnId: `o${minute}`,
    sessionId: 'sess',
    storylineId: 'story',
    turnOrder: minute,
    at: at(minute),
    cents,
    reason,
    dateLabel: 'Thursday, March 4',
  });

  it('writes what an outcome moved as an entry, the same way round', () => {
    const { balanceCents, entries } = tabLedger([], {
      openingCents: 50_000,
      outcomes: [outcome(-30_000, 1), outcome(15_000, 2, null), outcome(0, 3)],
    });
    expect(balanceCents).toBe(35_000);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      id: 'outcome:o1',
      kind: 'purchase',
      status: 'paid',
      person: null,
      merchant: null,
      note: 'rent',
      amountCents: 30_000,
      changeCents: -30_000,
      dateLabel: 'Thursday, March 4',
      fromOutcome: true,
    });
    expect(entries[1]).toMatchObject({ kind: 'received', note: 'money in', changeCents: 15_000 });
  });

  it('applies a life\u2019s bank surfaces as written, below $0 too: they were fitted to what could be spent', () => {
    const { balanceCents, entries } = tabLedger(
      [
        beat('purchase', 2_000, { writtenAt: at(5) }),
        beat('received', 1_000, { writtenAt: at(6) }),
      ],
      { openingCents: 10_000, outcomes: [outcome(-45_000, 1)], overdraft: true }
    );
    // 100 − 450 = −350; the purchase is taken whole; the $10 in is added.
    expect(entries.find((e) => e.kind === 'purchase' && !e.fromOutcome)!.changeCents).toBe(-2_000);
    expect(balanceCents).toBe(-36_000);
  });

  it('names an entry that only clears a debt', () => {
    const { entries } = tabLedger([], {
      openingCents: 0,
      outcomes: [{ ...outcome(20_000, 2, 'received'), cleared: true }],
      overdraft: true,
    });
    expect(entries[0]).toMatchObject({
      kind: 'received',
      note: 'debt cleared',
      changeCents: 20_000,
    });
  });

  it('can go below $0 by an outcome, and a story\u2019s bank surface never takes from an overdrawn account', () => {
    const { balanceCents, entries } = tabLedger(
      [
        beat('purchase', 2_000, { writtenAt: at(5) }),
        beat('received', 1_000, { writtenAt: at(6) }),
      ],
      { openingCents: 10_000, outcomes: [outcome(-45_000, 1)] }
    );
    // 100 − 450 = −350; the purchase takes nothing; the $10 in is added.
    expect(entries.find((e) => e.kind === 'purchase' && !e.fromOutcome)!.changeCents).toBe(0);
    expect(balanceCents).toBe(-34_000);
  });

  it('leaves the story game’s account exactly as it was: no outcomes, never below $0', () => {
    const { balanceCents } = tabLedger([beat('sent', 999_999)]);
    expect(balanceCents).toBe(0);
  });
});

describe('fitting a beat to the balance', () => {
  it('writes what the reader pays no bigger than the balance', () => {
    for (const kind of ['sent', 'purchase', 'request'] as const) {
      const { surfaces, fitted } = fitToBalance([stored(kind, 4800)], 3000, { ending: false });
      expect(cents(surfaces)).toEqual([3000]);
      expect(fitted).toBe(true);
    }
  });

  it('leaves anything that fits, and money coming in, alone', () => {
    const fits = fitToBalance([stored('purchase', 650)], 3000, { ending: false });
    expect(cents(fits.surfaces)).toEqual([650]);
    expect(fits.fitted).toBe(false);
    expect(cents(fitToBalance([stored('received', 9000)], 0, { ending: false }).surfaces)).toEqual([
      9000,
    ]);
  });

  it('leaves out anything the reader would pay at $0', () => {
    const { surfaces, fitted, dropped } = fitToBalance([stored('request', 1800)], 0, {
      ending: false,
    });
    expect(surfaces).toEqual([]);
    expect(fitted).toBe(true);
    expect(dropped).toEqual(['request']);
  });

  it('never puts a request on an ending, which is never answered', () => {
    expect(fitToBalance([stored('request', 1800)], 5000, { ending: true }).surfaces).toEqual([]);
    expect(cents(fitToBalance([stored('purchase', 650)], 5000, { ending: true }).surfaces)).toEqual(
      [650]
    );
  });

  it('passes every other surface through', () => {
    const texts = { type: 'imessage_notifications', version: 1, payload: {} };
    expect(fitToBalance([texts], 0, { ending: false }).surfaces).toEqual([texts]);
  });
});

describe('choices that act in tab', () => {
  const texts = { type: 'imessage_notifications', version: 1, payload: {} };

  it('keeps a pay and a decline on a request beat, once each, pointing at it', () => {
    expect(
      tabActsFor(['bank_pay', 'none', 'bank_decline', 'bank_pay'], [texts, stored('request', 1800)])
    ).toEqual([{ type: 'bank_pay', surface: 1 }, null, { type: 'bank_decline', surface: 1 }, null]);
  });

  it('drops every act on a beat with no request', () => {
    for (const surfaces of [[], [texts], [stored('purchase', 650)], [stored('received', 2000)]]) {
      expect(tabActsFor(['bank_pay', 'bank_decline'], surfaces)).toEqual([null, null]);
    }
  });

  it('drops an act type it does not know', () => {
    expect(tabActsFor(['calendar_accept', undefined, null], [stored('request', 1800)])).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('reads a stored act back at its surface as resolved, or not at all', () => {
    const request = surface('request', 1800);
    expect(readAct({ type: 'bank_pay', surface: 1 }, [null, 0], [request])).toEqual({
      type: 'bank_pay',
      surface: 0,
    });
    expect(readAct({ type: 'bank_pay', surface: 0 }, [null, 0], [request])).toBeNull();
    expect(readAct({ type: 'calendar_accept', surface: 0 }, [0], [request])).toBeNull();
    expect(readAct({ type: 'bank_pay', surface: 0 }, [0], [surface('purchase', 650)])).toBeNull();
    expect(readAct(null, [0], [request])).toBeNull();
    expect(readAct('garbage', [0], [request])).toBeNull();
    expect(tabActFits(request)).toBe(true);
    expect(tabActFits(surface('received', 2000))).toBe(false);
  });
});
