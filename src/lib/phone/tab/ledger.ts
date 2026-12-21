import type { NewTurnSurface, ResolvedBankTransaction, SurfacePerson } from '@/lib/surfaces';
import { BANK_TYPE, bankPayloadSchema, type BankKind } from '@/lib/surfaces/bank.surface';
import { storedActSchema } from '../acts';

/**
 * tab's balance and history, worked out from the story. Pure: `tab.service.ts`
 * reads, this decides.
 *
 * There is no ledger table. Every transaction is a `bank_transaction` surface
 * on one of the player's beats, and a request is paid or declined by the
 * choice picked on its beat (`turn_choices.act`). So the bank is the story,
 * read one way: it can never disagree with it, answering twice can't pay
 * twice, and deleting a story (or the account) takes its money with it,
 * through the cascades every beat already has.
 *
 * One ledger per account (`tab.service.ts` picks which beats are whose): the
 * story game's, every story the player has played, opening at
 * `STARTING_BALANCE_CENTS`; and each dealt life's own (the life game), that
 * life's beats alone, opening at what its sheet dealt
 * (`LifeSheet.startingBalanceCents`, `openingCents` here). So a new life
 * starts its bank again without touching anything stored.
 *
 * The balance never goes below $0:
 * whatever the reader pays is written no bigger than the balance
 * (`fitToBalance`), and the fold here clamps again, so two stories written at
 * once, or a story deleted from under later spending, still never take it
 * below $0.
 *
 * A life's account has one more kind of entry (the life game, unit B2b): what
 * a decision's outcome did to the money bar, in dollars (`TabOutcome`, from
 * `story_turns.outcome.moneyCents`, worked out once by `moneyMove`,
 * src/lib/life/money.ts). Those are applied as they were written, so a life's
 * balance can go below $0: the overdraft, which `moneyMove` only ever writes
 * when the money bar is at zero. A bank surface still never takes more than
 * the account holds.
 */

/** The story game's account starts with this, once: a plausible, fixed balance of about $240. */
export const STARTING_BALANCE_CENTS = 24_160;

/** One bank surface as read, with the beat it was on and what was picked there. */
export type TabBeat = {
  /** `turn_surfaces.id`: the transaction's id. */
  surfaceId: string;
  /** Its position among the beat's stored surfaces, which an act points at. */
  position: number;
  turnId: string;
  sessionId: string;
  storylineId: string;
  turnOrder: number;
  /** When the beat was written: when the money moved, or the request arrived. */
  writtenAt: Date;
  /** When the beat was answered, or null while it's open. */
  answeredAt: Date | null;
  /** The stored act of the choice picked on that beat, or null (none, or not answered). */
  pickedAct: unknown;
  surface: ResolvedBankTransaction;
};

/**
 * What an outcome in a life did to the bank: the money bar's step, in cents,
 * signed. One per answered beat at most, and only in a life's account.
 */
export type TabOutcome = {
  turnId: string;
  sessionId: string;
  storylineId: string;
  turnOrder: number;
  /** When the beat was answered: when the money moved. */
  at: Date;
  /** Signed: in is positive. Never zero. */
  cents: number;
  /** The one word the outcome gave for it ("rent", "wages"), or null. */
  reason: string | null;
  /** What kind of money it was (`TAB_CATEGORIES`, category.ts), when the outcome said. */
  category?: string | null;
  /** The life's date at that beat, as the app shows it. */
  dateLabel: string | null;
  /** The entry only clears a debt, beside a bank surface that brought money in. */
  cleared?: boolean;
};

export type TabStatus = 'open' | 'paid' | 'declined';

export type TabEntry = {
  id: string;
  kind: BankKind;
  /** A request is open until its beat is answered; then paid or declined. Anything else is paid. */
  status: TabStatus;
  person: SurfacePerson | null;
  merchant: string | null;
  note: string;
  what: string | null;
  eventLabel: string | null;
  planId: string | null;
  /** What it was for, as written on the surface: always positive. */
  amountCents: number;
  /**
   * What it did to the balance, signed (in is positive), or null when nothing
   * moved (an open or declined request). Can be less than `amountCents` only
   * where the balance clamped it.
   */
  changeCents: number | null;
  /** When it arrived. */
  at: Date;
  /** When a request was answered; for anything else, when it arrived. Null while open. */
  settledAt: Date | null;
  clockTime: string | null;
  dateLabel: string | null;
  storylineId: string;
  sessionId: string;
  turnId: string;
  /** Written by a decision's outcome in a life, not by a bank surface. Absent otherwise. */
  fromOutcome?: true;
  /** On an entry an outcome wrote: the outcome writer's kind of money, when it gave one. */
  category?: string;
};

/** What an outcome's entry is called when the outcome gave no word for it. */
export const OUTCOME_NOTES = { in: 'money in', out: 'money out', cleared: 'debt cleared' } as const;

/** Whether the pick on that beat paid this request: a `bank_pay` act pointing at it. */
function paidBy(pickedAct: unknown, position: number): boolean {
  const act = storedActSchema.safeParse(pickedAct);
  return act.success && act.data.type === 'bank_pay' && act.data.surface === position;
}

/**
 * The balance now, and every transaction, oldest first. Money moves in time
 * order (a request when it was paid, anything else when it arrived), and a
 * debit takes at most what the balance holds.
 */
export function tabLedger(
  beats: readonly TabBeat[],
  {
    openingCents = STARTING_BALANCE_CENTS,
    outcomes = [],
    overdraft = false,
  }: {
    openingCents?: number;
    /** A life's account only: what its outcomes did to the money bar. */
    outcomes?: readonly TabOutcome[];
    /**
     * A life's account only: its bank surfaces are applied as written, below
     * $0 too. They were fitted when written to what the account could pay
     * out, which with an empty money bar reaches under zero (money.ts).
     */
    overdraft?: boolean;
  } = {}
): {
  balanceCents: number;
  entries: TabEntry[];
} {
  const entries: TabEntry[] = beats.map((beat) => {
    const { surface } = beat;
    let status: TabStatus = 'paid';
    let settledAt: Date | null = beat.writtenAt;
    if (surface.kind === 'request') {
      settledAt = beat.answeredAt;
      status =
        beat.answeredAt === null
          ? 'open'
          : paidBy(beat.pickedAct, beat.position)
            ? 'paid'
            : 'declined';
    }
    return {
      id: beat.surfaceId,
      kind: surface.kind,
      status,
      person: surface.person,
      merchant: surface.merchant,
      note: surface.note,
      what: surface.what,
      eventLabel: surface.eventLabel,
      planId: surface.planId,
      amountCents: surface.amountCents,
      changeCents: null,
      at: beat.writtenAt,
      settledAt,
      clockTime: surface.clockTime,
      dateLabel: surface.dateLabel,
      storylineId: beat.storylineId,
      sessionId: beat.sessionId,
      turnId: beat.turnId,
    };
  });

  // What outcomes moved: money in is `received`, money out a `purchase` with
  // nobody and nowhere on it, noted with the outcome's one word.
  const moved = outcomes.filter((outcome) => outcome.cents !== 0);
  const fromOutcomes: TabEntry[] = moved.map((outcome) => ({
    id: `outcome:${outcome.turnId}`,
    kind: outcome.cents > 0 ? 'received' : 'purchase',
    status: 'paid',
    person: null,
    merchant: null,
    note: outcome.cleared
      ? OUTCOME_NOTES.cleared
      : (outcome.reason ?? (outcome.cents > 0 ? OUTCOME_NOTES.in : OUTCOME_NOTES.out)),
    what: null,
    eventLabel: null,
    planId: null,
    amountCents: Math.abs(outcome.cents),
    changeCents: outcome.cents,
    at: outcome.at,
    settledAt: outcome.at,
    clockTime: null,
    dateLabel: outcome.dateLabel,
    storylineId: outcome.storylineId,
    sessionId: outcome.sessionId,
    turnId: outcome.turnId,
    fromOutcome: true,
    // Clearing a debt is the bank's own entry, never the writer's kind of money.
    ...(outcome.category && !outcome.cleared ? { category: outcome.category } : {}),
  }));
  const orders = [...beats.map((beat) => beat.turnOrder), ...moved.map((o) => o.turnOrder)];
  entries.push(...fromOutcomes);

  // Each movement once, in the order it happened.
  const moves = entries
    .map((entry, i) => ({ entry, order: orders[i] ?? 0, i }))
    .filter(({ entry }) => entry.status === 'paid' && entry.settledAt !== null)
    .sort(
      (a, b) =>
        a.entry.settledAt!.getTime() - b.entry.settledAt!.getTime() ||
        a.entry.at.getTime() - b.entry.at.getTime() ||
        a.order - b.order ||
        a.i - b.i
    );

  let balance = Math.max(0, openingCents);
  for (const { entry } of moves) {
    if (entry.fromOutcome) {
      // As it was written: the only thing that can take a balance below $0.
      balance += entry.changeCents ?? 0;
    } else if (entry.kind === 'received') {
      entry.changeCents = entry.amountCents;
      balance += entry.amountCents;
    } else {
      // Never more than is there; from an overdrawn account, nothing. (A
      // life's were held to its own limit when written, and count whole.)
      const taken = overdraft
        ? entry.amountCents
        : Math.min(entry.amountCents, Math.max(0, balance));
      entry.changeCents = taken === 0 ? 0 : -taken;
      balance -= taken;
    }
  }

  entries.sort((a, b) => a.at.getTime() - b.at.getTime());
  return { balanceCents: balance, entries };
}

/** The kinds that take money from the reader once they happen. */
const DEBITS: readonly BankKind[] = ['sent', 'purchase', 'request'];

/**
 * A beat's surfaces as they may be stored, given the balance when it was
 * written. Whatever the reader pays (a send, a purchase, a request they might
 * pay) is written no bigger than the balance: smaller if it was bigger, and
 * not at all at $0. A request is never on an ending, which is never answered,
 * so it could never be paid or declined. `fitted` says whether anything was
 * written smaller or left out, and `dropped` the kinds left out, for analytics.
 */
export function fitToBalance(
  surfaces: readonly NewTurnSurface[],
  balanceCents: number,
  { ending }: { ending: boolean }
): { surfaces: NewTurnSurface[]; fitted: boolean; dropped: BankKind[] } {
  let balance = Math.max(0, balanceCents);
  let fitted = false;
  const dropped: BankKind[] = [];
  const kept = surfaces.flatMap((surface): NewTurnSurface[] => {
    if (surface.type !== BANK_TYPE) return [surface];
    const parsed = bankPayloadSchema.safeParse(surface.payload);
    if (!parsed.success) return [surface];
    const payload = parsed.data;
    if (ending && payload.kind === 'request') {
      dropped.push(payload.kind);
      return [];
    }
    if (!DEBITS.includes(payload.kind)) return [surface];
    if (balance <= 0) {
      fitted = true;
      dropped.push(payload.kind);
      return [];
    }
    const amountCents = Math.min(payload.amountCents, balance);
    if (amountCents < payload.amountCents) fitted = true;
    // A request isn't paid until it's answered: the balance is only held for
    // what moves now.
    if (payload.kind !== 'request') balance -= amountCents;
    return [{ ...surface, payload: { ...payload, amountCents } }];
  });
  return { surfaces: kept, fitted, dropped };
}
