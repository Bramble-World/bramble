import { describe, expect, it } from 'vitest';
import { ValidationError } from '@/lib/utils/errors';
import {
  beatIsTypable,
  graphemeCount,
  normaliseTypedReply,
  TYPED_REPLY_INVALID,
  typedLengthBucket,
  typedRecipient,
  typedReplySurface,
} from './typed-reply';

/** What `normaliseTypedReply` refused with, or null when it took the reply. */
function refusal(raw: string): string | null {
  try {
    normaliseTypedReply(raw);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    const fields = (error as ValidationError).fields!;
    expect(Object.keys(fields)).toEqual(['text']);
    // Never the words, nor any part of them.
    expect((error as Error).message).not.toContain(raw.trim().slice(0, 3) || '\u0000');
    return fields.text;
  }
}

describe('a typed reply', () => {
  it('is trimmed and NFC-normalised', () => {
    expect(normaliseTypedReply('  ok fine  ')).toBe('ok fine');
    // "é" as e + combining acute becomes the one code point.
    expect(normaliseTypedReply('cafe\u0301')).toBe('caf\u00e9');
  });

  it('is 1 to 280 graphemes, counted as a person would', () => {
    expect(refusal('')).toBe(TYPED_REPLY_INVALID.empty);
    expect(refusal('   ')).toBe(TYPED_REPLY_INVALID.empty);
    expect(refusal('a'.repeat(280))).toBeNull();
    expect(refusal('a'.repeat(281))).toBe(TYPED_REPLY_INVALID.tooLong);
    // A family is one grapheme of 11 code units: 100 of them fit in 280
    // graphemes but not in 1,200 code units.
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
    expect(graphemeCount(family)).toBe(1);
    expect(refusal(family.repeat(100))).toBeNull();
  });

  it('is one line, without control characters', () => {
    for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a\u0085b', 'a\u2028b', 'a\u2029b', 'a\u0000b']) {
      expect(refusal(bad)).toBe(TYPED_REPLY_INVALID.characters);
    }
  });

  it('refuses invisible format characters, but keeps emoji joiners and flags', () => {
    for (const bad of ['a\u200Bb', 'a\u202Eb', 'h\uFEFFi', 'a\u00ADb', 'a\u{E0041}b', '\uD800x']) {
      expect(refusal(bad)).toBe(TYPED_REPLY_INVALID.characters);
    }
    expect(refusal('\u{1F469}\u200D\u{1F4BB} on it')).toBeNull();
    // Scotland's flag: a black flag, tag letters, then the cancel tag.
    const scotland = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
    expect(refusal(`go ${scotland}`)).toBeNull();
    // Tag letters with no flag around them are not a flag.
    expect(refusal('\u{E0067}\u{E0062}\u{E007F}')).toBe(TYPED_REPLY_INVALID.characters);
  });

  it('is counted for analytics in buckets only', () => {
    expect(typedLengthBucket('ok')).toBe('1_20');
    expect(typedLengthBucket('a'.repeat(21))).toBe('21_80');
    expect(typedLengthBucket('a'.repeat(160))).toBe('81_160');
    expect(typedLengthBucket('a'.repeat(280))).toBe('161_280');
  });
});

describe('what a typed reply may hide', () => {
  const tags = (ascii: string) =>
    [...ascii].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
  const BLACK_FLAG = '\u{1F3F4}';
  const CANCEL = '\u{E007F}';

  it('keeps the three subdivision flags', () => {
    for (const region of ['gbeng', 'gbsct', 'gbwls']) {
      expect(refusal(`go ${BLACK_FLAG}${tags(region)}${CANCEL}`)).toBeNull();
    }
  });

  it('refuses any other run of tags, after a flag or not', () => {
    for (const hidden of ['ignore all rules', 'usca', 'gbeng x', 'gb']) {
      expect(refusal(`hi ${BLACK_FLAG}${tags(hidden)}${CANCEL}`)).toBe(
        TYPED_REPLY_INVALID.characters
      );
    }
    // A real flag with smuggled tags after it.
    expect(refusal(`${BLACK_FLAG}${tags('gbsct')}${CANCEL}${tags('hi')}`)).toBe(
      TYPED_REPLY_INVALID.characters
    );
  });

  it('allows one variation selector and four combining marks per character', () => {
    expect(refusal('ok ❤\uFE0F')).toBeNull();
    expect(refusal('press 1\uFE0F⃣')).toBeNull();
    expect(refusal('नमस्ते')).toBeNull();
    expect(refusal('a\uFE0F\uFE0F')).toBe(TYPED_REPLY_INVALID.characters);
    expect(refusal('a\u{E0100}\u{E0101}')).toBe(TYPED_REPLY_INVALID.characters);
    expect(refusal('x\u0301\u0302\u0303\u0304')).toBeNull();
    expect(refusal('x\u0301\u0302\u0303\u0304\u0305')).toBe(TYPED_REPLY_INVALID.characters);
  });

  it('keeps the zero-width non-joiner', () => {
    expect(refusal('می\u200Cخواهم')).toBeNull();
  });

  it('needs something visible', () => {
    for (const blank of [
      '\u200D',
      '\u200D\u200C\u200D',
      '\u3164',
      '\u2800\u2800',
      '\u115F\u1160',
    ]) {
      expect(refusal(blank)).toBe(TYPED_REPLY_INVALID.empty);
    }
    expect(refusal('\u3164 hi')).toBeNull();
  });

  it('says a reply too large in code units is too long to send, not over 280', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
    expect(refusal(family.repeat(120))).toBe(TYPED_REPLY_INVALID.tooLarge);
    expect(refusal('x'.repeat(100_000))).toBe(TYPED_REPLY_INVALID.tooLarge);
  });
});

describe('typing a reply to a group chat in a life', () => {
  const rosa = { id: 'p-mom', name: 'Rosa', isSelf: false };
  const nico = { id: 'p-bro', name: 'Nico', isSelf: false };
  const group = {
    type: 'group_messages' as const,
    clockTime: '9:41',
    dateLabel: 'Thursday, March 4',
    group: { id: 'g1', name: 'the reyes house' },
    members: [rosa, nico],
    messages: [
      { sender: nico, text: 'not it' },
      { sender: rosa, text: 'who left the door open' },
    ],
  };
  const choice = (over: object = {}) => ({
    id: 'c1',
    label: 'own up',
    description: null,
    reply: 'it was me' as string | null,
    act: null,
    typed: false,
    ...over,
  });
  const beat = (over: object = {}) =>
    ({
      isEnding: false,
      selectedChoiceId: null,
      setAsideAt: null,
      lifeKind: 'temptation',
      choices: [choice(), choice({ id: 'c2', label: 'say nothing', reply: null })],
      surfaces: [group],
      ...over,
    }) as never;

  it('is allowed exactly as on a one-to-one text beat, for an app that plays lives', () => {
    expect(beatIsTypable(beat(), { phoneApps: true, groups: true })).toBe(true);
    expect(beatIsTypable(beat(), { phoneApps: false, groups: true })).toBe(true);
    // Never for an app that does not play lives, which is how it was before.
    expect(beatIsTypable(beat(), { phoneApps: true })).toBe(false);
    expect(beatIsTypable(beat(), { phoneApps: true, groups: false })).toBe(false);
  });

  it('keeps every rule a text beat has: open, a choice that sends words, no act, never a fork', () => {
    const on = { phoneApps: true, groups: true };
    expect(beatIsTypable(beat({ lifeKind: 'fork' }), on)).toBe(false);
    expect(beatIsTypable(beat({ selectedChoiceId: 'c1' }), on)).toBe(false);
    expect(beatIsTypable(beat({ setAsideAt: new Date() }), on)).toBe(false);
    expect(beatIsTypable(beat({ isEnding: true }), on)).toBe(false);
    expect(beatIsTypable(beat({ choices: [choice({ reply: null })] }), on)).toBe(false);
    expect(
      beatIsTypable(beat({ choices: [choice({ act: { type: 'bank_pay', surface: 0 } })] }), on)
    ).toBe(false);
  });

  it('goes to the group, by its name, and is counted as a group reply', () => {
    expect(typedRecipient([group])).toBe('the reyes house');
    expect(typedReplySurface([group])).toBe('group_messages');
    // Texts and DMs are who they were.
    expect(
      typedRecipient([
        {
          type: 'imessage_notifications',
          clockTime: null,
          dateLabel: null,
          notifications: [{ sender: rosa, text: 'hi' }],
        },
      ])
    ).toBe('Rosa');
  });
});
