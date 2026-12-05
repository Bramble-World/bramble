import { describe, expect, it } from 'vitest';
import {
  BANK_TYPE,
  MAX_AMOUNT_CENTS,
  bankFromModel,
  bankHistoryLine,
  bankPayloadSchema,
  dollars,
  isEverydayMoney,
  resolveBank,
  type BankModelFields,
  type BankPayload,
} from './bank.surface';
import {
  resolveSurfaces,
  resolveSurfacesIndexed,
  surfaceHistoryLine,
  surfacesFromModel,
  withoutPhoneApps,
  type ResolvedSurface,
} from '.';

const cast = [
  { id: 'c-you', personId: 'p-you', isSelf: true },
  { id: 'c-nessa', personId: 'p-nessa', isSelf: false },
];
const people = new Map([
  ['p-you', { id: 'p-you', name: 'Blossom', isSelf: true }],
  ['p-nessa', { id: 'p-nessa', name: 'Nessa', isSelf: false }],
]);

const request: BankModelFields = {
  bankKind: 'request',
  bankCharacterId: 'c-nessa',
  bankMerchant: null,
  bankAmount: 18,
  bankNote: '🍕 pizza night',
  bankWhat: null,
  bankWhen: null,
  clockTime: '1:41',
  dateLabel: null,
};
const tickets: BankModelFields = {
  bankKind: 'purchase',
  bankCharacterId: null,
  bankMerchant: 'the paper moons',
  bankAmount: 48,
  bankNote: '🎟️ finally!!',
  bankWhat: '2 tickets · ferry hall',
  bankWhen: 'tue, dec 15, 8 pm',
  clockTime: null,
  dateLabel: null,
};

const payload = (fields: BankModelFields) => bankFromModel(fields, cast)?.payload as BankPayload;

describe('a bank surface from the model', () => {
  it('stores a request from someone met, in cents, with both ids', () => {
    expect(bankFromModel(request, cast)).toEqual({
      type: BANK_TYPE,
      version: 1,
      payload: {
        kind: 'request',
        characterId: 'c-nessa',
        personId: 'p-nessa',
        merchant: null,
        amountCents: 1800,
        note: '🍕 pizza night',
        what: null,
        eventLabel: null,
        planId: null,
        clockTime: '1:41',
        dateLabel: null,
      },
    });
  });

  it('rounds dollars to cents', () => {
    expect(payload({ ...request, bankAmount: 6.5 }).amountCents).toBe(650);
    expect(payload({ ...request, bankAmount: 12.345 }).amountCents).toBe(1235);
  });

  it('stores a purchase from a place, with tickets and a plan link left empty', () => {
    expect(payload(tickets)).toMatchObject({
      kind: 'purchase',
      characterId: null,
      personId: null,
      merchant: 'the paper moons',
      amountCents: 4800,
      what: '2 tickets · ferry hall',
      eventLabel: 'tue, dec 15, 8 pm',
      planId: null,
    });
  });

  it('never stores a person on a purchase, nor tickets on a payment', () => {
    expect(payload({ ...tickets, bankCharacterId: 'c-nessa' }).personId).toBeNull();
    expect(payload({ ...request, bankWhat: '2 tickets', bankMerchant: 'deli' })).toMatchObject({
      merchant: null,
      what: null,
    });
  });

  it('drops it with someone unmet, the reader, or no one', () => {
    for (const bankCharacterId of ['c-stranger', 'c-you', null]) {
      expect(bankFromModel({ ...request, bankCharacterId }, cast)).toBeNull();
    }
    expect(bankFromModel({ ...tickets, bankMerchant: null }, cast)).toBeNull();
  });

  it('drops anything but a small everyday amount', () => {
    for (const bankAmount of [0, -5, 0.001, MAX_AMOUNT_CENTS / 100 + 0.01, NaN, null]) {
      expect(bankFromModel({ ...request, bankAmount }, cast)).toBeNull();
    }
    expect(payload({ ...request, bankAmount: MAX_AMOUNT_CENTS / 100 }).amountCents).toBe(
      MAX_AMOUNT_CENTS
    );
  });

  it('drops it without a note or with an unknown kind', () => {
    expect(bankFromModel({ ...request, bankNote: '  ' }, cast)).toBeNull();
    expect(
      bankFromModel({ ...request, bankKind: 'loan' as unknown as 'request' }, cast)
    ).toBeNull();
  });

  it('keeps drinking, gambling, debt and money stress out', () => {
    for (const bankNote of [
      '🍺 beers',
      'the bet',
      'rent this month',
      'my loan',
      'casino night',
      'vodka',
      'broke again',
      '🍻 friday!!',
      '🎰 lucky',
      'drinks after',
      'the raffle',
      'overdue',
    ]) {
      expect(isEverydayMoney(bankNote)).toBe(false);
      expect(bankFromModel({ ...request, bankNote }, cast)).toBeNull();
    }
    expect(bankFromModel({ ...tickets, bankMerchant: 'lucky casino' }, cast)).toBeNull();
    for (const fine of ['🍕 pizza night', '☕ owed you one', '🚕 cab home', '🧋 boba run']) {
      expect(isEverydayMoney(fine)).toBe(true);
    }
  });

  it('is what surfacesFromModel stores for a bank beat', () => {
    expect(
      surfacesFromModel(
        { surfaceKind: 'bank_transaction', notifications: [], ...request },
        cast
      ).map((s) => s.type)
    ).toEqual([BANK_TYPE]);
  });
});

describe('a stored bank surface', () => {
  it('validates the payload: one person or one place, never both', () => {
    const ok = payload(request);
    expect(bankPayloadSchema.safeParse(ok).success).toBe(true);
    expect(bankPayloadSchema.safeParse({ ...ok, merchant: 'deli' }).success).toBe(false);
    expect(bankPayloadSchema.safeParse({ ...payload(tickets), personId: 'p-nessa' }).success).toBe(
      false
    );
    expect(bankPayloadSchema.safeParse({ ...ok, amountCents: 0 }).success).toBe(false);
  });

  it('resolves the person, and is skipped when they are gone or the reader', () => {
    expect(resolveBank(payload(request), people)?.person?.name).toBe('Nessa');
    expect(resolveBank(payload(request), new Map())).toBeNull();
    expect(resolveBank({ ...payload(request), personId: 'p-you' }, people)).toBeNull();
    expect(resolveBank(payload(tickets), new Map())?.merchant).toBe('the paper moons');
  });

  it('is read back through the registry, and skipped at an unknown version', () => {
    const stored = bankFromModel(request, cast)!;
    expect(resolveSurfaces([stored], people)[0]).toMatchObject({
      type: BANK_TYPE,
      kind: 'request',
    });
    expect(resolveSurfaces([{ ...stored, version: 2 }], people)).toEqual([]);
  });

  it('says where each stored surface landed, for acts pointing at them', () => {
    const stored = bankFromModel(request, cast)!;
    const gone = { type: 'unknown_thing', version: 1, payload: {} };
    expect(resolveSurfacesIndexed([gone, stored], people).indexOf).toEqual([null, 0]);
  });

  it('has a history line later beats can remember', () => {
    const resolved = resolveSurfaces([bankFromModel(request, cast)!], people)[0];
    expect(surfaceHistoryLine(resolved)).toBe('On tab — Nessa requested $18.00 · 🍕 pizza night');
    const bought = resolveSurfaces([bankFromModel(tickets, cast)!], people)[0];
    expect(bankHistoryLine(bought as Extract<ResolvedSurface, { type: 'bank_transaction' }>)).toBe(
      'On tab — you paid the paper moons $48.00 · 🎟️ finally!! (2 tickets · ferry hall, tue, dec 15, 8 pm)'
    );
  });

  it('is left out for an app that cannot show phone apps', () => {
    const resolved = resolveSurfaces([bankFromModel(request, cast)!], people);
    expect(withoutPhoneApps(resolved)).toEqual([]);
  });
});

describe('dollars', () => {
  it('shows two decimals', () => {
    expect(dollars(1800)).toBe('$18.00');
    expect(dollars(650)).toBe('$6.50');
    expect(dollars(5)).toBe('$0.05');
    expect(dollars(24160)).toBe('$241.60');
    expect(dollars(123456)).toBe('$1,234.56');
  });
});

describe('who may be written money', () => {
  const covered = { isAdmin: true, phoneApps: true, firstStory: false };

  it('is exactly who may be written DMs: tab is part of the phone-apps group', async () => {
    const { receivableSurfaceKinds } = await import('./receivable');
    const kinds = (over: Partial<Parameters<typeof receivableSurfaceKinds>[0]>) =>
      receivableSurfaceKinds({ ...covered, ...over }, 'off');
    expect(kinds({})).toContain('bank_transaction');
    expect(kinds({})).toContain('dm_messages');
    for (const over of [
      { phoneApps: false },
      { phoneApps: undefined },
      { isGuest: true },
      { firstStory: true },
      { nextStoryOpening: true },
      { isAdmin: false },
    ]) {
      expect(kinds(over)).not.toContain('bank_transaction');
      expect(kinds(over)).not.toContain('dm_messages');
    }
  });
});
