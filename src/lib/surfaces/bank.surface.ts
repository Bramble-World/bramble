import { z } from 'zod';
import type {
  NewTurnSurface,
  ResolvedBankTransaction,
  SurfaceCastMember,
  SurfacePerson,
} from './surfaces.types';

/**
 * Money moving in tab, the phone's bank app (phone apps, phase 2): someone
 * paid the reader, the reader paid someone, someone asks the reader to pay
 * them back, or the reader bought something (lunch, a cab, tickets). Arrives
 * on the lock screen as tab's notification and opens in tab.
 *
 * One type with a `kind` rather than one type per kind: every kind has the
 * same few fields (an amount, a note, who or where), and the app shows them
 * all in one activity list.
 *
 * The amount lives here and only here: a choice that pays a request carries
 * an `act` pointing at this surface (`src/lib/phone/tab/acts.ts`), never the
 * amount again, and tab's history is built from these surfaces and those acts
 * (`src/lib/phone/tab/ledger.ts`), so the bank can never disagree with the
 * story.
 */
export const BANK_TYPE = 'bank_transaction';
export const BANK_VERSION = 1;

export const BANK_KINDS = ['received', 'sent', 'request', 'purchase'] as const;
export type BankKind = (typeof BANK_KINDS)[number];

/** The kinds that are with someone in the cast; a purchase is from a place. */
const WITH_A_PERSON: readonly BankKind[] = ['received', 'sent', 'request'];

/**
 * Small everyday amounts only: a coffee, a pizza split, a cab, concert
 * tickets. Anything bigger is not written (players are 16+ and include minors).
 */
export const MAX_AMOUNT_CENTS = 10_000;
/**
 * The most a stored transaction can be, whoever wrote it: a life's adult
 * stages move hundreds and thousands (`maxBankCents`, src/lib/life/money.ts).
 * A story's writer is still held to `MAX_AMOUNT_CENTS` (`bankFromModel`).
 */
export const MAX_STORED_AMOUNT_CENTS = 1_000_000;
const MAX_NOTE = 60;
const MAX_MERCHANT = 40;
const MAX_WHAT = 60;
const MAX_EVENT = 40;
const MAX_CLOCK = 16;
const MAX_DATE = 40;

/**
 * What is stored. A person is both ids, as on texts and DMs (the person is
 * looked up when shown, so a rename flows through); a purchase has a merchant
 * instead, never a person.
 *
 * `planId` is the link from a ticket to its plan in soon, the calendar: set
 * when the ticket is stored, or when the plan is (src/lib/phone/tab/tickets.ts),
 * and null on anything else. Read back with the plan, so a plan gone leaves it
 * pointing at nothing, shown as none.
 */
export const bankPayloadSchema = z
  .object({
    kind: z.enum(BANK_KINDS),
    characterId: z.string().min(1).nullable(),
    personId: z.string().min(1).nullable(),
    merchant: z.string().min(1).max(MAX_MERCHANT).nullable(),
    amountCents: z.number().int().min(1).max(MAX_STORED_AMOUNT_CENTS),
    note: z.string().min(1).max(MAX_NOTE),
    what: z.string().min(1).max(MAX_WHAT).nullable(),
    eventLabel: z.string().min(1).max(MAX_EVENT).nullable(),
    planId: z.string().min(1).nullable(),
    clockTime: z.string().max(MAX_CLOCK).nullable(),
    dateLabel: z.string().max(MAX_DATE).nullable(),
  })
  .refine(
    (p) =>
      WITH_A_PERSON.includes(p.kind)
        ? p.personId !== null &&
          p.characterId !== null &&
          p.merchant === null &&
          p.what === null &&
          p.eventLabel === null
        : p.personId === null && p.characterId === null && p.merchant !== null,
    'Money moves with one person in the cast, or a purchase is from one named place'
  );

export type BankPayload = z.infer<typeof bankPayloadSchema>;

/** The model's half of the turn output that describes this surface. */
export type BankModelFields = {
  bankKind: BankKind | null;
  /** Who it's with, by id. Null for a purchase. */
  bankCharacterId: string | null;
  /** Where a purchase was made: "corner deli". Null otherwise. */
  bankMerchant: string | null;
  /** Dollars, as the model writes them: 18, 6.5. */
  bankAmount: number | null;
  /** An emoji and a few words: "🍕 pizza night". */
  bankNote: string | null;
  /** Tickets only: what they are, "2 tickets · ferry hall". */
  bankWhat: string | null;
  /** Tickets only: when the event is, "tue, dec 15, 8 pm". */
  bankWhen: string | null;
  clockTime: string | null;
  dateLabel: string | null;
};

/**
 * Words that keep money out of where it doesn't belong for a reader who may
 * be 16: drinking, gambling, debt and money stress. The prompt says so; this
 * is the server holding the line when the model doesn't. A surface naming any
 * of them is dropped, and the beat plays without it.
 */
const NOT_EVERYDAY = new RegExp(
  '\\b(' +
    [
      // Drinking and drugs.
      'beers?|wine|vodka|tequila|whiske?y|rum|liquor|booze|cocktails?|shots|champagne',
      'margaritas?|mimosas?|sangria|sake|soju|ipas?|keg|bars?|pubs?|brewery|happy hour',
      'drinks|seltzers?|white claw|hookah|weed|thc|edibles?|dispensary|vapes?|juul',
      'nicotine|cigarettes?|cigs',
      // Gambling.
      'casino|bets?|betting|wager\\w*|gambl\\w*|poker|lotto|lottery|raffle|slots|blackjack',
      'parlay|sportsbook|draftkings|fanduel',
      // Debt and money stress.
      // Not "owe": "☕ owed you one" is friends evening up, not debt.
      'loans?|debts?|overdue|overdraft|overdrawn|broke|rent|bills?',
      'collections|credit card|payday|interest|tuition|afford',
    ].join('|') +
    ')\\b',
  'iu'
);

/** Emoji for drinking and gambling: a note is "one emoji and a few words". */
const NOT_EVERYDAY_EMOJI =
  /[\u{1F37A}\u{1F37B}\u{1F377}\u{1F378}\u{1F379}\u{1F942}\u{1F37E}\u{1F376}\u{1F943}\u{1F3B0}\u{1F3B2}\u{1F0CF}\u{1F6AC}]/u;

/** Whether a line of a bank surface is everyday money, safe for anyone 16+. */
export function isEverydayMoney(text: string): boolean {
  return !NOT_EVERYDAY.test(text) && !NOT_EVERYDAY_EMOJI.test(text);
}

/**
 * Turns what the model wrote into something safe to store, or nothing.
 *
 * With a person: they must be someone the reader has met (the caller has cut
 * `cast` to them), and not the reader. A purchase: a place, never a person.
 * An amount out of range, a missing note, or a line that isn't everyday money
 * drops the surface; the beat plays as text.
 */
export function bankFromModel(
  fields: BankModelFields,
  cast: SurfaceCastMember[],
  /**
   * A life's beat (the life game): the most it may move at the character's
   * stage, bigger amounts written down to it rather than dropped, and whether
   * the everyday-money words still apply (they do while the character is
   * under 18; an adult's bank has rent, loans and bar tabs in it).
   */
  life?: { maxCents: number; everydayOnly: boolean }
): NewTurnSurface | null {
  const kind = fields.bankKind;
  if (!kind || !BANK_KINDS.includes(kind)) return null;

  const amount = fields.bankAmount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  let amountCents = Math.round(amount * 100);
  if (life) amountCents = Math.min(amountCents, life.maxCents, MAX_STORED_AMOUNT_CENTS);
  if (amountCents < 1 || amountCents > (life ? MAX_STORED_AMOUNT_CENTS : MAX_AMOUNT_CENTS)) {
    return null;
  }

  const note = fields.bankNote?.trim() ?? '';
  if (!note || note.length > MAX_NOTE) return null;

  let who: Pick<BankPayload, 'characterId' | 'personId' | 'merchant' | 'what' | 'eventLabel'>;
  if (WITH_A_PERSON.includes(kind)) {
    const senders = new Map(cast.filter((c) => !c.isSelf).map((c) => [c.id, c]));
    const person = senders.get(fields.bankCharacterId?.trim() ?? '');
    if (!person) return null;
    who = {
      characterId: person.id,
      personId: person.personId,
      merchant: null,
      what: null,
      eventLabel: null,
    };
  } else {
    const merchant = fields.bankMerchant?.trim() ?? '';
    if (!merchant || merchant.length > MAX_MERCHANT) return null;
    who = {
      characterId: null,
      personId: null,
      merchant,
      what: shortOrNull(fields.bankWhat, MAX_WHAT),
      eventLabel: shortOrNull(fields.bankWhen, MAX_EVENT),
    };
  }

  const lines = [note, who.merchant, who.what, who.eventLabel].filter(
    (line): line is string => line !== null
  );
  if ((!life || life.everydayOnly) && !lines.every(isEverydayMoney)) return null;

  const payload: BankPayload = {
    kind,
    ...who,
    amountCents,
    note,
    planId: null,
    clockTime: shortOrNull(fields.clockTime, MAX_CLOCK),
    dateLabel: shortOrNull(fields.dateLabel, MAX_DATE),
  };
  return { type: BANK_TYPE, version: BANK_VERSION, payload };
}

export function bankPersonIds(payload: BankPayload): string[] {
  return payload.personId ? [payload.personId] : [];
}

/** Looks the person up. A person who no longer exists takes the surface with them. */
export function resolveBank(
  payload: BankPayload,
  people: ReadonlyMap<string, SurfacePerson>
): ResolvedBankTransaction | null {
  let person: SurfacePerson | null = null;
  if (payload.personId) {
    const found = people.get(payload.personId);
    if (!found || found.isSelf) return null;
    person = found;
  }
  return {
    type: BANK_TYPE,
    kind: payload.kind,
    person,
    merchant: payload.merchant,
    amountCents: payload.amountCents,
    note: payload.note,
    what: payload.what,
    eventLabel: payload.eventLabel,
    planId: payload.planId,
    clockTime: payload.clockTime,
    dateLabel: payload.dateLabel,
  };
}

/** `$18.00`: how tab shows an amount, always two decimals. */
export function dollars(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100);
  const part = String(Math.abs(cents) % 100).padStart(2, '0');
  return `$${whole.toLocaleString('en-US')}.${part}`;
}

/** `On tab: Nessa requested $18.00 · 🍕 pizza night`, so later beats remember it. */
export function bankHistoryLine(surface: ResolvedBankTransaction): string {
  const amount = dollars(surface.amountCents);
  const who = surface.person?.name ?? surface.merchant ?? 'someone';
  const what = {
    received: `${who} sent you ${amount}`,
    sent: `you sent ${who} ${amount}`,
    request: `${who} requested ${amount}`,
    purchase: `you paid ${who} ${amount}`,
  }[surface.kind];
  const extra = [surface.what, surface.eventLabel].filter(Boolean).join(', ');
  return `On tab: ${what} · ${surface.note}${extra ? ` (${extra})` : ''}`;
}

function shortOrNull(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}
