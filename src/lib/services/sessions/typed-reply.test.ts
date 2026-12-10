import { describe, expect, it } from 'vitest';
import { ValidationError } from '@/lib/utils/errors';
import {
  graphemeCount,
  normaliseTypedReply,
  TYPED_REPLY_INVALID,
  typedLengthBucket,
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
    expect(refusal(family.repeat(120))).toBe(TYPED_REPLY_INVALID.tooLong);
    expect(refusal('x'.repeat(100_000))).toBe(TYPED_REPLY_INVALID.tooLong);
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
