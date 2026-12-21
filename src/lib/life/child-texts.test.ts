import { describe, expect, it } from 'vitest';
import {
  LIFE_CHOICE_BLANK,
  LIFE_TURN_BLANK,
  type LifeTurnOutput,
} from '@/lib/ai/prompts/life-play.prompt';
import {
  CHILD_TEXTS_FROM_AGE,
  childSenders,
  childOnlyListed,
  childTextsLine,
  textsYet,
  tooYoungToText,
  withoutChildSenders,
} from './child-texts';

/** A cast of four: a child born when the character was 30, a child of unknown age, a partner and a friend. */
const cast = [
  { characterId: 'kid', kind: 'child', bornAtAge: 30 },
  { characterId: 'unknown-kid', kind: 'child', bornAtAge: null },
  { characterId: 'partner', kind: 'partner', bornAtAge: -1 },
  { characterId: 'friend', kind: 'friend', bornAtAge: null },
];
const resolve = (handle: string | null | undefined) =>
  cast.find((member) => member.characterId === handle)?.characterId ?? null;

const written = (over: Partial<LifeTurnOutput>): LifeTurnOutput => ({
  ...LIFE_TURN_BLANK,
  kind: 'temptation',
  revealsTwist: false,
  sinceAmount: 2,
  sinceUnit: 'months',
  headline: 'Something comes up.',
  surfaceKind: 'none',
  clockTime: null,
  notifications: [],
  narrative: 'You have to decide.',
  choices: [
    {
      label: 'say yes',
      description: null,
      reply: null,
      risk: 'some',
      leansOn: null,
      involvesCharacterId: null,
      usesGift: false,
      romance: 'none',
      ...LIFE_CHOICE_BLANK,
    },
  ],
  ...over,
});

describe('small children don’t text', () => {
  it('starts at twelve, for the character’s own child only', () => {
    expect(CHILD_TEXTS_FROM_AGE).toBe(12);
    const child = { kind: 'child', bornAtAge: 30 };
    // Born when the character was 30: eleven at 41, twelve at 42.
    expect(textsYet(child, 30)).toBe(false);
    expect(textsYet(child, 41)).toBe(false);
    expect(textsYet(child, 42)).toBe(true);
    expect(textsYet(child, 70)).toBe(true);
    // A child whose age nobody knows is too young.
    expect(textsYet({ kind: 'child', bornAtAge: null }, 80)).toBe(false);
    // Nobody else is ever too young to text: a little brother, a friend of unknown age.
    expect(textsYet({ kind: 'family', bornAtAge: 13 }, 16)).toBe(true);
    expect(textsYet({ kind: 'friend', bornAtAge: null }, 16)).toBe(true);
    expect(textsYet({ kind: null, bornAtAge: null }, 16)).toBe(true);
  });

  it('names who in a cast is too young, by the age the beat is stamped with', () => {
    expect([...tooYoungToText(cast, 35)].sort()).toEqual(['kid', 'unknown-kid']);
    expect([...tooYoungToText(cast, 42)]).toEqual(['unknown-kid']);
  });

  it('finds a small child sending on every surface, and being added to a group', () => {
    const young = tooYoungToText(cast, 35);
    const from = (over: Partial<LifeTurnOutput>) => childSenders(written(over), resolve, young);
    const text = (who: string) => ({ senderCharacterId: who, text: 'hi' });
    expect(from({ surfaceKind: 'imessage_notifications', notifications: [text('kid')] })).toEqual([
      'kid',
    ]);
    expect(from({ surfaceKind: 'dm_messages', notifications: [text('kid')] })).toEqual(['kid']);
    expect(
      from({
        surfaceKind: 'group_messages',
        notifications: [text('partner'), text('friend')],
        groupMemberCharacterIds: ['partner', 'friend', 'kid', 'unknown-kid'],
      })
    ).toEqual(['kid', 'unknown-kid']);
    expect(from({ surfaceKind: 'email', emailFromCharacterId: 'kid' })).toEqual(['kid']);
    expect(from({ surfaceKind: 'bank_transaction', bankCharacterId: 'kid' })).toEqual(['kid']);
    expect(from({ surfaceKind: 'calendar_invite', inviteFromCharacterId: 'kid' })).toEqual(['kid']);
    // Nobody small: nothing found. Nor on a plain beat, or once they are twelve.
    expect(
      from({ surfaceKind: 'imessage_notifications', notifications: [text('friend')] })
    ).toEqual([]);
    expect(from({ surfaceKind: 'none', notifications: [text('kid')] })).toEqual([]);
    expect(
      childSenders(
        written({ surfaceKind: 'imessage_notifications', notifications: [text('kid')] }),
        resolve,
        tooYoungToText(cast, 42)
      )
    ).toEqual([]);
    // A field of another surface is not a sender: an invite a child is going to.
    expect(
      from({
        surfaceKind: 'calendar_invite',
        inviteFromCharacterId: 'partner',
        inviteGoingCharacterIds: ['kid'],
        bankCharacterId: 'kid',
      })
    ).toEqual([]);
  });

  it('takes out what they sent and nothing else', () => {
    const young = tooYoungToText(cast, 35);
    const text = (who: string, words = 'hi') => ({ senderCharacterId: who, text: words });
    const group = written({
      surfaceKind: 'group_messages',
      notifications: [text('kid', 'mama'), text('partner', 'home late'), text('friend', 'ok')],
      groupMemberCharacterIds: ['partner', 'kid', 'friend'],
      groupName: 'the house',
    });
    const fixed = withoutChildSenders(group, resolve, young);
    expect(fixed.notifications).toEqual([text('partner', 'home late'), text('friend', 'ok')]);
    expect(fixed.groupMemberCharacterIds).toEqual(['partner', 'friend']);
    expect({ ...fixed, notifications: [], groupMemberCharacterIds: [] }).toEqual({
      ...group,
      notifications: [],
      groupMemberCharacterIds: [],
    });
    // A surface that is theirs alone becomes a plain beat.
    for (const over of [
      { surfaceKind: 'email' as const, emailFromCharacterId: 'kid' },
      { surfaceKind: 'bank_transaction' as const, bankCharacterId: 'kid' },
      { surfaceKind: 'calendar_invite' as const, inviteFromCharacterId: 'kid' },
    ]) {
      expect(withoutChildSenders(written(over), resolve, young).surfaceKind).toBe('none');
    }
    // Texts only from them: no texts left (which is a plain beat, `buildLifeSurfaces`).
    expect(
      withoutChildSenders(
        written({ surfaceKind: 'imessage_notifications', notifications: [text('kid')] }),
        resolve,
        young
      ).notifications
    ).toEqual([]);
    // Nothing of theirs: the same object back.
    const fine = written({
      surfaceKind: 'imessage_notifications',
      notifications: [text('friend')],
    });
    expect(withoutChildSenders(fine, resolve, young)).toBe(fine);
  });

  it('tells the next write why, in our words and the cast’s names', () => {
    const line = childTextsLine(['June']);
    expect(line).toContain('June');
    expect(line).toContain(`under ${CHILD_TEXTS_FROM_AGE}`);
    expect(childTextsLine([])).toContain('a small child');
  });
});

describe('what is left when a small child’s part is taken out', () => {
  const young = tooYoungToText(cast, 35);
  const choice = written({}).choices[0];
  it('is clean only when they sent nothing: listed in a group and no more', () => {
    const group = written({
      surfaceKind: 'group_messages',
      notifications: [{ senderCharacterId: 'friend', text: 'hi' }],
      groupName: 'the house',
      groupMemberCharacterIds: ['friend', 'partner', 'kid'],
    });
    expect(childOnlyListed(group, resolve, young)).toBe(true);
    // They sent one of several: the narrative and the choices may be about it.
    const sent = {
      ...group,
      notifications: [...group.notifications, { senderCharacterId: 'kid', text: 'mama' }],
    };
    expect(childOnlyListed(sent, resolve, young)).toBe(false);
    expect(
      childOnlyListed(
        written({ surfaceKind: 'bank_transaction', bankKind: 'request', bankCharacterId: 'kid' }),
        resolve,
        young
      )
    ).toBe(false);
  });

  it('leaves no reply and no act on a beat whose surface was theirs alone', () => {
    const choices = [
      { ...choice, label: 'text back', reply: 'hi baby', act: 'none' as const },
      { ...choice, label: 'pay it', reply: null, act: 'bank_pay' as const },
    ];
    const texts = withoutChildSenders(
      written({
        surfaceKind: 'imessage_notifications',
        notifications: [{ senderCharacterId: 'kid', text: 'mama' }],
        choices,
      }),
      resolve,
      young
    );
    expect(texts.surfaceKind).toBe('none');
    expect(texts.notifications).toEqual([]);
    expect(texts.choices.map((c) => [c.reply, c.act])).toEqual([
      [null, 'none'],
      [null, 'none'],
    ]);
    const money = withoutChildSenders(
      written({
        surfaceKind: 'bank_transaction',
        bankKind: 'request',
        bankCharacterId: 'kid',
        choices,
      }),
      resolve,
      young
    );
    expect(money.surfaceKind).toBe('none');
    expect(money.choices.every((c) => c.reply === null && c.act === 'none')).toBe(true);
    // Someone else's messages are still there: the replies still have somewhere to go.
    const mixed = withoutChildSenders(
      written({
        surfaceKind: 'imessage_notifications',
        notifications: [
          { senderCharacterId: 'kid', text: 'mama' },
          { senderCharacterId: 'friend', text: 'you up' },
        ],
        choices,
      }),
      resolve,
      young
    );
    expect(mixed.surfaceKind).toBe('imessage_notifications');
    expect(mixed.choices[0].reply).toBe('hi baby');
  });
});
