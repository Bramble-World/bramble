import { describe, expect, it } from 'vitest';
import {
  GROUP_TYPE,
  MAX_GROUP_MESSAGES,
  groupFromModel,
  groupHistoryLine,
  groupSenders,
} from './group.surface';
import { bankFromModel } from './bank.surface';
import { calendarInviteFromModel } from './calendar-invite.surface';
import {
  ALL_SURFACE_KINDS,
  SURFACE_KINDS,
  resolveSurfaces,
  surfacePersonIds,
  withoutLifeSurfaces,
} from '.';

const cast = [
  { id: 'c-me', personId: 'p-me', isSelf: true },
  { id: 'c-mom', personId: 'p-mom', isSelf: false },
  { id: 'c-bro', personId: 'p-bro', isSelf: false },
];
const people = new Map([
  ['p-me', { id: 'p-me', name: 'Ava', isSelf: true }],
  ['p-mom', { id: 'p-mom', name: 'Rosa', isSelf: false }],
  ['p-bro', { id: 'p-bro', name: 'Nico', isSelf: false }],
]);
const group = { id: 'g1', name: 'the reyes house' };
const fields = (notifications: Array<{ senderCharacterId: string; text: string }>) => ({
  clockTime: '9:41',
  dateLabel: 'Thursday, March 4',
  notifications,
});

describe('a group chat surface', () => {
  it('keeps several senders in one named thread, newest first, as texts are kept', () => {
    const surface = groupFromModel(
      fields([
        { senderCharacterId: 'c-bro', text: 'not it' },
        { senderCharacterId: 'c-mom', text: 'who left the door open\nanswer me' },
      ]),
      cast,
      group
    )!;
    expect(surface.type).toBe(GROUP_TYPE);
    expect(surfacePersonIds([surface]).sort()).toEqual(['p-bro', 'p-mom']);
    const [resolved] = resolveSurfaces([surface], people);
    expect(resolved).toEqual({
      type: 'group_messages',
      clockTime: '9:41',
      dateLabel: 'Thursday, March 4',
      group: { id: 'g1', name: 'the reyes house' },
      // No membership given: whoever sent.
      members: [people.get('p-bro'), people.get('p-mom')],
      messages: [
        { sender: people.get('p-bro'), text: 'not it' },
        { sender: people.get('p-mom'), text: 'answer me' },
        { sender: people.get('p-mom'), text: 'who left the door open' },
      ],
    });
    expect(groupHistoryLine(resolved as never)).toBe(
      'In the group chat "the reyes house", Rosa: "who left the door open"; Rosa: "answer me"; Nico: "not it"'
    );
  });

  it('carries everyone in the group, whether or not they sent anything, and never the reader', () => {
    const wide = [...cast, { id: 'c-dad', personId: 'p-dad', isSelf: false }];
    const everyone = new Map([...people, ['p-dad', { id: 'p-dad', name: 'Luis', isSelf: false }]]);
    // The group as the life keeps it: character ids, here with the reader
    // and someone who is not in the cast at all.
    const placed = { ...group, members: ['c-mom', 'c-dad', 'c-bro', 'c-me', 'c-stranger'] };
    const surface = groupFromModel(
      fields([{ senderCharacterId: 'c-bro', text: 'not it' }]),
      wide,
      placed
    )!;
    expect((surface.payload as { memberIds: string[] }).memberIds).toEqual([
      'p-mom',
      'p-dad',
      'p-bro',
    ]);
    // Looked up with the senders: the members are people to read too.
    expect(surfacePersonIds([surface]).sort()).toEqual(['p-bro', 'p-dad', 'p-mom']);
    const [resolved] = resolveSurfaces([surface], everyone);
    expect(resolved.type === 'group_messages' && resolved.members).toEqual([
      everyone.get('p-mom'),
      everyone.get('p-dad'),
      everyone.get('p-bro'),
    ]);
    // A member who can no longer be read is left out; the thread stays.
    const [without] = resolveSurfaces([surface], people);
    expect(without.type === 'group_messages' && without.members).toEqual([
      people.get('p-mom'),
      people.get('p-bro'),
    ]);
    // A sender is always a member, even when the group's list lacks them.
    const lone = groupFromModel(fields([{ senderCharacterId: 'c-bro', text: 'hi' }]), wide, {
      ...group,
      members: ['c-mom'],
    })!;
    expect((lone.payload as { memberIds: string[] }).memberIds).toEqual(['p-mom', 'p-bro']);
    // A surface stored before membership was kept reads as its senders.
    const old: Record<string, unknown> = { ...(surface.payload as object) };
    delete old.memberIds;
    const [before] = resolveSurfaces([{ ...surface, payload: old }], everyone);
    expect(before.type === 'group_messages' && before.members).toEqual([everyone.get('p-bro')]);
  });

  it('only ever has senders from the cast, never the reader, and at most four messages', () => {
    const written = fields([
      { senderCharacterId: 'c-me', text: 'me' },
      { senderCharacterId: 'c-stranger', text: 'hi' },
      ...Array.from({ length: 6 }, (_, i) => ({ senderCharacterId: 'c-mom', text: `m${i}` })),
    ]);
    expect(groupSenders(written, cast)).toEqual(['c-mom']);
    const [resolved] = resolveSurfaces([groupFromModel(written, cast, group)!], people);
    expect(resolved.type === 'group_messages' && resolved.messages).toHaveLength(
      MAX_GROUP_MESSAGES
    );
    expect(
      groupFromModel(fields([{ senderCharacterId: 'c-me', text: 'x' }]), cast, group)
    ).toBeNull();
  });

  it('is no story writer’s kind, and is never handed to an app that does not play lives', () => {
    expect(ALL_SURFACE_KINDS).not.toContain(GROUP_TYPE);
    expect(SURFACE_KINDS).toEqual(['none', 'imessage_notifications']);
    const surface = groupFromModel(
      fields(['a', 'b', 'c', 'd'].map((text) => ({ senderCharacterId: 'c-mom', text }))),
      cast,
      group
    )!;
    const sent = withoutLifeSurfaces(resolveSurfaces([surface], people));
    expect(sent).toEqual([
      {
        type: 'imessage_notifications',
        clockTime: '9:41',
        dateLabel: 'Thursday, March 4',
        notifications: ['a', 'b', 'c'].map((text) => ({ sender: people.get('p-mom'), text })),
      },
    ]);
  });
});

describe('the bank in a life', () => {
  const bank = (amount: number, note: string) => ({
    bankKind: 'purchase' as const,
    bankCharacterId: null,
    bankMerchant: 'harlow property group',
    bankAmount: amount,
    bankNote: note,
    bankWhat: null,
    bankWhen: null,
    clockTime: null,
    dateLabel: null,
  });
  it('holds a story to small everyday money, exactly as before', () => {
    expect(bankFromModel(bank(1200, '🏠 rent'), cast)).toBeNull();
    expect(bankFromModel(bank(80, '🏠 rent'), cast)).toBeNull();
    expect(bankFromModel(bank(80, '🎟 tickets'), cast)).not.toBeNull();
  });
  it('lets an adult pay rent, and writes an amount over the stage’s most down to it', () => {
    const life = { maxCents: 200_000, everydayOnly: false };
    const rent = bankFromModel(bank(1200, '🏠 rent'), cast, life)!;
    expect((rent.payload as { amountCents: number }).amountCents).toBe(120_000);
    const big = bankFromModel(bank(90_000, '🏠 rent'), cast, life)!;
    expect((big.payload as { amountCents: number }).amountCents).toBe(200_000);
    expect(resolveSurfaces([big], people)).toHaveLength(1);
  });
  it('keeps the everyday words while the character is under 18', () => {
    expect(
      bankFromModel(bank(20, '🍺 beers'), cast, { maxCents: 7_500, everydayOnly: true })
    ).toBeNull();
  });
});

describe('a calendar invite in a life', () => {
  const invite = {
    inviteFromCharacterId: 'c-mom',
    inviteTitle: 'dinner',
    inviteDay: 'weekday' as const,
    inviteWeekday: 'saturday' as const,
    inviteInDays: null,
    inviteMonth: null,
    inviteDayOfMonth: null,
    inviteTime: '19:00',
    invitePlace: null,
    inviteNote: null,
    inviteGoingCharacterIds: [],
  };
  it('is dated on the life’s clock, never the real date', () => {
    // 2041-03-06 is a Wednesday: the life's coming Saturday is the 9th.
    const surface = calendarInviteFromModel(invite, cast, null, {
      now: new Date('2026-12-18T12:00:00Z'),
      timeZone: 'America/New_York',
      lifeDate: '2041-03-06',
    })!;
    expect(surface.payload).toMatchObject({
      date: '2041-03-09',
      time: '19:00',
      timeZone: 'UTC',
      approximate: false,
    });
  });
});
