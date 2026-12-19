import { describe, expect, it } from 'vitest';
import {
  LIFE_CHOICE_BLANK,
  LIFE_TURN_BLANK,
  type LifeTurnOutput,
} from '@/lib/ai/prompts/life-play.prompt';
import { resolveSurfaces } from '@/lib/surfaces';
import { dateLabelOf } from './clock';
import {
  bankMoved,
  bankMovedCents,
  buildLifeSurfaces,
  lifeBeatWords,
  peopleOn,
  tripDateLabel,
} from './surfaces';

const cast = [
  { id: 'c-me', personId: 'p-me', name: 'Ava', isSelf: true },
  { id: 'c-mom', personId: 'p-mom', name: 'Rosa', isSelf: false },
  { id: 'c-bro', personId: 'p-bro', name: 'Nico', isSelf: false },
];
const people = new Map(
  cast.map((c) => [c.personId, { id: c.personId, name: c.name, isSelf: c.isSelf }])
);
const ALL = [
  'none',
  'imessage_notifications',
  'group_messages',
  'dm_messages',
  'email',
  'boarding_pass',
  'bank_transaction',
  'calendar_invite',
] as const;
const choice = (label: string, over: Partial<LifeTurnOutput['choices'][number]> = {}) => ({
  label,
  description: null,
  reply: null,
  risk: 'some' as const,
  leansOn: null,
  involvesCharacterId: null,
  usesGift: false,
  romance: 'none' as const,
  ...LIFE_CHOICE_BLANK,
  ...over,
});
const beat = (over: Partial<LifeTurnOutput>): LifeTurnOutput => ({
  ...LIFE_TURN_BLANK,
  kind: 'temptation',
  revealsTwist: false,
  sinceAmount: 2,
  sinceUnit: 'months',
  headline: 'Something comes up.',
  surfaceKind: 'none',
  clockTime: '9:41',
  notifications: [],
  narrative: 'You decide.',
  choices: [choice('yes'), choice('no')],
  ...over,
});
let n = 0;
const ctx = (over: Partial<Parameters<typeof buildLifeSurfaces>[1]> = {}) => ({
  kinds: ALL,
  cast,
  date: '2041-03-06',
  age: 30,
  stage: 3,
  groups: [],
  spendableCents: 500_000,
  newId: () => `g${++n}`,
  ...over,
});
const texts = [
  { senderCharacterId: 'c-bro', text: 'not it' },
  { senderCharacterId: 'c-mom', text: 'who left the door open' },
];

describe('what a life’s situation arrives on', () => {
  it('stamps texts, DMs, group chats and money with the life’s date, whatever the writer put', () => {
    for (const surfaceKind of [
      'imessage_notifications',
      'dm_messages',
      'group_messages',
    ] as const) {
      const built = buildLifeSurfaces(
        beat({
          surfaceKind,
          notifications: texts,
          groupName: 'the reyes house',
          groupMemberCharacterIds: ['c-mom', 'c-bro'],
        }),
        ctx()
      );
      expect(built.kind).toBe(surfaceKind);
      const [surface] = resolveSurfaces(built.surfaces, people);
      expect(surface).toMatchObject({ type: surfaceKind, dateLabel: dateLabelOf('2041-03-06') });
    }
    const bank = buildLifeSurfaces(
      beat({
        surfaceKind: 'bank_transaction',
        bankKind: 'received',
        bankCharacterId: 'c-mom',
        bankAmount: 300,
        bankNote: 'for the deposit',
      }),
      ctx()
    );
    expect(resolveSurfaces(bank.surfaces, people)[0]).toMatchObject({
      type: 'bank_transaction',
      amountCents: 30_000,
      dateLabel: dateLabelOf('2041-03-06'),
    });
  });

  it('keeps a group chat as one named thread, and the same thread the next time', () => {
    const first = buildLifeSurfaces(
      beat({
        surfaceKind: 'group_messages',
        notifications: texts,
        groupName: 'The Reyes House',
        groupMemberCharacterIds: ['c-mom', 'c-bro'],
      }),
      ctx()
    );
    expect(first.groups).toEqual([
      { id: expect.any(String), name: 'the reyes house', members: ['c-mom', 'c-bro'] },
    ]);
    const again = buildLifeSurfaces(
      beat({
        surfaceKind: 'group_messages',
        notifications: texts.slice(0, 1),
        groupId: first.groups![0].id,
      }),
      ctx({ groups: first.groups! })
    );
    const [surface] = resolveSurfaces(again.surfaces, people);
    expect(surface).toMatchObject({
      type: 'group_messages',
      group: { id: first.groups![0].id, name: 'the reyes house' },
    });
    // Nothing about the group changed: nothing to store again.
    expect(again.groups).toBeNull();
  });

  it('shows a group chat with no group to be in as ordinary texts', () => {
    const built = buildLifeSurfaces(
      beat({ surfaceKind: 'group_messages', notifications: texts.slice(1), groupName: 'solo' }),
      ctx()
    );
    expect(built.kind).toBe('imessage_notifications');
    expect(built.groups).toBeNull();
    expect(resolveSurfaces(built.surfaces, people)[0].type).toBe('imessage_notifications');
  });

  it('follows what stories do without the phone’s apps: a DM as texts, money and invites as a plain beat', () => {
    const kinds = ['none', 'imessage_notifications', 'group_messages'] as const;
    const dm = buildLifeSurfaces(
      beat({ surfaceKind: 'dm_messages', notifications: texts.slice(1) }),
      ctx({ kinds })
    );
    expect(dm.kind).toBe('imessage_notifications');
    expect(dm.surfaces[0].type).toBe('imessage_notifications');
    for (const surfaceKind of [
      'bank_transaction',
      'calendar_invite',
      'email',
      'boarding_pass',
    ] as const) {
      const built = buildLifeSurfaces(
        beat({
          surfaceKind,
          bankKind: 'received',
          bankCharacterId: 'c-mom',
          bankAmount: 20,
          bankNote: 'gas',
        }),
        ctx({ kinds })
      );
      expect(built).toMatchObject({ kind: 'none', surfaces: [] });
    }
  });

  it('dates an invite and a boarding pass on the life’s calendar', () => {
    const invite = buildLifeSurfaces(
      beat({
        surfaceKind: 'calendar_invite',
        inviteFromCharacterId: 'c-mom',
        inviteTitle: 'dinner',
        inviteDay: 'weekday',
        inviteWeekday: 'saturday',
        inviteTime: '19:00',
        choices: [
          choice('go', { act: 'calendar_accept' }),
          choice('skip', { act: 'calendar_decline' }),
        ],
      }),
      ctx()
    );
    expect(invite.surfaces[0].payload).toMatchObject({
      date: '2041-03-09',
      timeZone: 'UTC',
      approximate: false,
    });
    expect(invite.acts).toEqual([
      { type: 'calendar_accept', surface: 0 },
      { type: 'calendar_decline', surface: 0 },
    ]);

    expect(tripDateLabel('2041-03-06', 3)).toBe('SAT 03/09');
    expect(tripDateLabel('2041-03-06', null)).toBe('WED 03/06');
    const trip = buildLifeSurfaces(
      beat({
        surfaceKind: 'boarding_pass',
        tripFromCode: 'cmh',
        tripFromCity: 'columbus',
        tripToCode: 'TUS',
        tripToCity: 'tucson',
        tripDateLabel: 'FRI 12/18',
        tripBoardsLabel: '9:40 PM',
        tripGate: 'B12',
        tripSeat: '14A',
        tripFlight: 'BR 214',
        tripInDays: 3,
      }),
      ctx()
    );
    expect(trip.surfaces[0].payload).toMatchObject({ dateLabel: 'SAT 03/09', fromCode: 'CMH' });
  });

  it('holds a bank beat to the stage’s money and to what the account has', () => {
    const big = buildLifeSurfaces(
      beat({
        surfaceKind: 'bank_transaction',
        bankKind: 'purchase',
        bankMerchant: 'harlow property group',
        bankAmount: 90_000,
        bankNote: 'rent',
      }),
      ctx({ spendableCents: 120_000 })
    );
    // Stage 3 moves at most $2,000; the account has $1,200.
    expect((big.surfaces[0].payload as { amountCents: number }).amountCents).toBe(120_000);
    const broke = buildLifeSurfaces(
      beat({
        surfaceKind: 'bank_transaction',
        bankKind: 'sent',
        bankCharacterId: 'c-mom',
        bankAmount: 50,
        bankNote: 'gas',
      }),
      ctx({ spendableCents: 0 })
    );
    expect(broke).toMatchObject({ kind: 'none', surfaces: [] });
    // Overdrawn with room left to the floor: the bank still works.
    const owing = buildLifeSurfaces(
      beat({
        surfaceKind: 'bank_transaction',
        bankKind: 'sent',
        bankCharacterId: 'c-mom',
        bankAmount: 900,
        bankNote: 'rent',
      }),
      ctx({ spendableCents: 30_000 })
    );
    expect(owing.kind).toBe('bank_transaction');
    expect((owing.surfaces[0].payload as { amountCents: number }).amountCents).toBe(30_000);
    // Under 18 the bank is everyday money only.
    const teen = buildLifeSurfaces(
      beat({
        surfaceKind: 'bank_transaction',
        bankKind: 'purchase',
        bankMerchant: 'corner bar',
        bankAmount: 20,
        bankNote: '🍺 beers',
      }),
      ctx({ age: 16, stage: 1 })
    );
    expect(teen.surfaces).toEqual([]);
  });
});

describe('what the bank moved on a beat', () => {
  const on = (bankKind: 'received' | 'sent' | 'purchase' | 'request') =>
    resolveSurfaces(
      buildLifeSurfaces(
        beat({
          surfaceKind: 'bank_transaction',
          bankKind,
          bankCharacterId: bankKind === 'purchase' ? null : 'c-mom',
          bankMerchant: bankKind === 'purchase' ? 'corner deli' : null,
          bankAmount: 40,
          bankNote: 'gas',
        }),
        ctx()
      ).surfaces,
      people
    );
  it('is signed: in for money received, out for money sent or spent', () => {
    expect(bankMovedCents(on('received'), null)).toBe(4_000);
    expect(bankMovedCents(on('sent'), null)).toBe(-4_000);
    expect(bankMovedCents(on('purchase'), null)).toBe(-4_000);
    expect(bankMovedCents([], null)).toBe(0);
  });
  it('says in a word what the bank did, for the money bar\u2019s reason', () => {
    expect(bankMoved(on('received'), null)).toEqual({ cents: 4_000, reason: 'received' });
    expect(bankMoved(on('sent'), null)).toEqual({ cents: -4_000, reason: 'sent' });
    expect(bankMoved(on('purchase'), null)).toEqual({ cents: -4_000, reason: 'bought' });
    expect(bankMoved(on('request'), { type: 'bank_pay', surface: 0 })).toEqual({
      cents: -4_000,
      reason: 'paid',
    });
    expect(bankMoved(on('request'), null)).toEqual({ cents: 0, reason: null });
  });
  it('is a request only when the pick paid it', () => {
    expect(bankMovedCents(on('request'), { type: 'bank_pay', surface: 0 })).toBe(-4_000);
    expect(bankMovedCents(on('request'), { type: 'bank_decline', surface: 0 })).toBe(0);
    expect(bankMovedCents(on('request'), null)).toBe(0);
  });
});

describe('what the guard reads', () => {
  it('is every word a beat can show: hints, facts, group names, emails, bank notes, invites, trips', () => {
    const words = lifeBeatWords(
      beat({
        headline: 'HEAD',
        narrative: 'NARR',
        notifications: [{ senderCharacterId: 'c-mom', text: 'TEXT' }],
        groupName: 'GROUP',
        emailFrom: 'EFROM',
        emailSubject: 'ESUBJ',
        emailBody: 'EBODY',
        bankMerchant: 'BMERCH',
        bankNote: 'BNOTE',
        bankWhat: 'BWHAT',
        bankWhen: 'BWHEN',
        inviteTitle: 'ITITLE',
        invitePlace: 'IPLACE',
        inviteNote: 'INOTE',
        tripFromCity: 'TFROM',
        tripToCity: 'TTO',
        tripWhenLabel: 'TWHEN',
        clockTime: 'CLOCK',
        emailTimeLabel: 'ETIME',
        inviteTime: 'ITIME',
        tripBoardsLabel: 'TBOARDS',
        tripGate: 'TGATE',
        tripSeat: 'TSEAT',
        tripFlight: 'TFLIGHT',
        tripFromCode: 'TFCODE',
        tripToCode: 'TTCODE',
        choices: [
          choice('LABEL', { description: 'DESC', reply: 'REPLY', hint: 'HINT', fact: 'FACT' }),
          choice('b'),
        ],
      })
    ).join(' ');
    for (const word of [
      'CLOCK',
      'ETIME',
      'ITIME',
      'TBOARDS',
      'TGATE',
      'TSEAT',
      'TFLIGHT',
      'TFCODE',
      'TTCODE',
      'HEAD',
      'NARR',
      'TEXT',
      'GROUP',
      'EFROM',
      'ESUBJ',
      'EBODY',
      'BMERCH',
      'BNOTE',
      'BWHAT',
      'BWHEN',
      'ITITLE',
      'IPLACE',
      'INOTE',
      'TFROM',
      'TTO',
      'TWHEN',
      'LABEL',
      'DESC',
      'REPLY',
      'HINT',
      'FACT',
    ]) {
      expect(words).toContain(word);
    }
  });

  it('knows everyone a beat’s surfaces put in front of the character', () => {
    const group = buildLifeSurfaces(
      beat({
        surfaceKind: 'group_messages',
        notifications: texts,
        groupName: 'fam',
        groupMemberCharacterIds: ['c-mom', 'c-bro'],
      }),
      ctx()
    );
    expect(peopleOn(resolveSurfaces(group.surfaces, people)).sort()).toEqual(['p-bro', 'p-mom']);
    const bank = buildLifeSurfaces(
      beat({
        surfaceKind: 'bank_transaction',
        bankKind: 'received',
        bankCharacterId: 'c-mom',
        bankAmount: 20,
        bankNote: 'gas',
      }),
      ctx()
    );
    expect(peopleOn(resolveSurfaces(bank.surfaces, people))).toEqual(['p-mom']);
  });
});
