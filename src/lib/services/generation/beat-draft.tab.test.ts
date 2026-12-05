import { describe, expect, it } from 'vitest';
import { beatDraft, type DraftCastMember } from './beat-draft';
import { fitToBalance } from '@/lib/phone/tab/ledger';

/** Money in tab streams whole: never an amount before its note and who it's with. */
const cast: DraftCastMember[] = [
  { id: 'c-you', personId: 'p-you', isSelf: true, name: 'Blossom' },
  { id: 'c-nessa', personId: 'p-nessa', isSelf: false, name: 'Nessa' },
];

const request = {
  isEnding: false,
  headline: 'Nessa wants the pizza money back.',
  surfaceKind: 'bank_transaction' as const,
  clockTime: '1:41',
  dateLabel: null,
  notifications: [],
  bankKind: 'request' as const,
  bankCharacterId: 'c-nessa',
  bankMerchant: null,
  bankAmount: 18,
  bankNote: '🍕 pizza night',
  bankWhat: null,
};

describe('a tab beat draft', () => {
  it('says what it is, and holds the surface until its last field is done', () => {
    const early = beatDraft(request, cast);
    expect(early.kind).toBe('bank_transaction');
    expect(early.surfaces).toEqual([]);
    expect(beatDraft({ ...request, bankWhen: null }, cast).surfaces).toEqual([]);
  });

  it('shows it whole once the model has moved on, as the saved one is checked', () => {
    const draft = beatDraft({ ...request, bankWhen: null, narrative: 'You' }, cast);
    expect(draft.surfaces).toEqual([
      expect.objectContaining({
        type: 'bank_transaction',
        kind: 'request',
        person: { id: 'p-nessa', name: 'Nessa', isSelf: false },
        amountCents: 1800,
        note: '🍕 pizza night',
        clockTime: '1:41',
      }),
    ]);
  });

  it('streams the amount the balance allows, the one that will be kept', () => {
    const draft = beatDraft(
      { ...request, bankWhen: null, narrative: 'You' },
      cast,
      (s) => fitToBalance(s, 1000, { ending: false }).surfaces
    );
    expect(draft.surfaces).toEqual([expect.objectContaining({ amountCents: 1000 })]);
  });

  it('never streams money with someone unmet, or that is not everyday', () => {
    expect(
      beatDraft({ ...request, bankCharacterId: 'c-x', bankWhen: null, narrative: 'You' }, cast)
        .surfaces
    ).toEqual([]);
    expect(
      beatDraft({ ...request, bankNote: '🍺 beers', bankWhen: null, narrative: 'You' }, cast)
        .surfaces
    ).toEqual([]);
  });
});

describe('a tab beat whose money is dropped', () => {
  it('turns plain once the surface is whole and empty, so it can be shown', () => {
    const dropped = { ...request, bankCharacterId: 'c-x', bankWhen: null };
    expect(beatDraft(dropped, cast).kind).toBe('bank_transaction');
    expect(beatDraft({ ...dropped, narrative: 'You' }, cast).kind).toBe('none');
    expect(
      beatDraft(
        { ...request, bankWhen: null, narrative: 'You' },
        cast,
        (s) => fitToBalance(s, 0, { ending: false }).surfaces
      ).kind
    ).toBe('none');
  });
});
