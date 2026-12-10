import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FIXTURE_TEXTING } from '@/lib/ai/fixtures';
import { DUET_PREMISES } from '@/lib/duets/seeds';
import { duetPremiseSchema } from '@/lib/duets/premise';
import { SEED_STORIES } from '@/lib/pool/seeds';
import {
  storyTemplateSchema,
  writtenStoryTemplateSchema,
  type StoryTemplate,
} from '@/lib/pool/template';
import {
  mergedVoiceProfile,
  readTexting,
  renderTexting,
  TEXTING_VERSION,
  textingIsCurrent,
  textingSchema,
  writtenTextingSchema,
  type TextingProfile,
} from './texting';

/**
 * Texting profiles (2026-12-09): how each person texts, concrete and stable,
 * fitting who they are, and never two alike in a story.
 */

const HYPE: TextingProfile = {
  case: 'lowercase, caps for emphasis',
  punctuation: 'none, "??" when she wants an answer',
  shape: 'bursts of 2 to 4 short texts',
  length: 'a few words',
  abbreviations: 'a lot',
  emoji: ['💀'],
  emojiHowOften: 'a lot',
  words: ['wait', 'ok but'],
  slang: ['gang', 'bro'],
  feelings: 'jokes it off',
  samples: ['nah gang, wbu?', 'bro WHAT 💀'],
};

const DRY: TextingProfile = {
  case: 'all lowercase',
  punctuation: 'none',
  shape: 'one text at a time',
  length: 'a few words',
  abbreviations: 'some',
  emoji: [],
  emojiHowOften: 'never',
  words: ['lol', 'ok'],
  slang: [],
  feelings: 'goes quiet',
  samples: ['lol ok', 'idk'],
};

const MOM: TextingProfile = {
  case: 'normal capitals',
  punctuation: 'periods, every time',
  shape: 'one text at a time',
  length: 'a sentence or two',
  abbreviations: 'never',
  emoji: ['👍'],
  emojiHowOften: 'rarely',
  words: ['Honey'],
  slang: [],
  feelings: 'asks three questions in a row',
  samples: ['Ok. Call me when you get there. Love, Mom', 'Did you eat?'],
};

describe('a texting profile', () => {
  it('parses a whole profile, and refuses one missing its samples or with too many', () => {
    expect(textingSchema.parse(HYPE)).toEqual(HYPE);
    expect(textingSchema.safeParse({ ...HYPE, samples: ['one'] }).success).toBe(false);
    expect(textingSchema.safeParse({ ...HYPE, slang: ['a', 'b', 'c'] }).success).toBe(false);
    expect(textingSchema.safeParse({ ...HYPE, emoji: ['1', '2', '3', '4'] }).success).toBe(false);
    expect(textingSchema.safeParse({ ...HYPE, abbreviations: 'tons' }).success).toBe(false);
  });

  it('is required of every field for structured output, but its version', () => {
    const schema = z.toJSONSchema(textingSchema) as { required: string[]; properties: object };
    expect([...schema.required, 'version'].sort()).toEqual(Object.keys(schema.properties).sort());
    // The version is stamped, never asked of a model.
    const written = z.toJSONSchema(writtenTextingSchema, { io: 'input' }) as {
      required: string[];
      properties: object;
    };
    expect(Object.keys(written.properties)).not.toContain('version');
    expect([...written.required].sort()).toEqual(Object.keys(written.properties).sort());
  });

  it('reads old voice profiles as having none, and an unreadable one as none', () => {
    const old = { vocabulary: ['ok'], tone: 'clipped', quirks: ['no caps'], sampleTurns: ['k'] };
    expect(readTexting((old as { texting?: unknown }).texting)).toBeNull();
    expect(readTexting(null)).toBeNull();
    expect(readTexting(undefined)).toBeNull();
    expect(readTexting({ case: 'all lowercase' })).toBeNull();
    expect(readTexting(HYPE)).toEqual(HYPE);
  });

  it('renders an abbreviating, slang-holding friend with her own slang and samples', () => {
    expect(renderTexting(HYPE)).toEqual([
      '  Texts: lowercase, caps for emphasis; none, "??" when she wants an answer; bursts of 2 to 4 short texts, a few words; abbreviates a lot; emoji a lot (💀); says "wait", "ok but"; their own slang "gang", "bro"; feelings: jokes it off.',
      '  Sounds like (style only; never send these exact texts): "nah gang, wbu?" / "bro WHAT 💀"',
    ]);
  });

  it('renders a dry friend and a mom with no slang, and a mom who never abbreviates', () => {
    const [dry] = renderTexting(DRY);
    expect(dry).toContain('abbreviates sometimes');
    expect(dry).toContain('never uses emoji');
    expect(dry).not.toContain('slang');
    const [mom, momSamples] = renderTexting(MOM);
    expect(mom).toContain('normal capitals');
    expect(mom).toContain('never abbreviates');
    expect(mom).toContain('emoji rarely (👍)');
    expect(mom).not.toContain('slang');
    expect(momSamples).toBe(
      '  Sounds like (style only; never send these exact texts): "Ok. Call me when you get there. Love, Mom" / "Did you eat?"'
    );
  });
});

describe('templates and texting', () => {
  const seed = SEED_STORIES['close-friends'];
  const withoutTexting: StoryTemplate = {
    ...seed,
    cast: seed.cast.map((member) => {
      const { texting: _texting, ...rest } = member;
      void _texting;
      return rest;
    }),
  };

  it('reads a stored template written before profiles', () => {
    expect(storyTemplateSchema.parse(withoutTexting).cast[0].texting).toBeUndefined();
    expect(duetPremiseSchema.safeParse(Object.values(DUET_PREMISES)[0]).success).toBe(true);
  });

  it('asks every writer for a profile for every cast member', () => {
    expect(writtenStoryTemplateSchema.safeParse(withoutTexting).success).toBe(false);
    const schema = z.toJSONSchema(writtenStoryTemplateSchema, { io: 'input' }) as {
      properties: { cast: { items: { required: string[] } } };
    };
    expect(schema.properties.cast.items.required).toContain('texting');
  });

  it("holds a writer's profile to its limits instead of failing the story", () => {
    const long = 'x'.repeat(300);
    const story = {
      ...seed,
      cast: seed.cast.map((member, i) =>
        i === 0
          ? {
              ...member,
              texting: {
                ...HYPE,
                punctuation: long,
                feelings: long,
                emoji: ['💀', '😭', '✨', '🙏', ''],
                words: ['wait', 'ok but', 'lol', 'omg'],
                slang: ['gang', 'bro', 'dude'],
                samples: ['nah gang, wbu?', long, 'bro WHAT', 'one more'],
              },
            }
          : i === 1
            ? { ...member, texting: { ...HYPE, samples: ['only one', '   '] } }
            : member
      ),
    };
    const parsed = writtenStoryTemplateSchema.parse(story);
    const held = parsed.cast[0].texting!;
    expect(held.punctuation).toHaveLength(80);
    expect(held.feelings).toHaveLength(120);
    expect(held.emoji).toEqual(['💀', '😭', '✨']);
    expect(held.words).toEqual(['wait', 'ok but', 'lol']);
    expect(held.slang).toEqual(['gang', 'bro']);
    expect(held.samples).toEqual(['nah gang, wbu?', 'x'.repeat(120), 'bro WHAT']);
    // Too little left to be a profile: dropped, and the story still stands.
    expect(parsed.cast[1].texting).toBeUndefined();
    expect(parsed.cast).toHaveLength(seed.cast.length);
  });

  it('reads a stored template with an unreadable profile as having none', () => {
    const stored = {
      ...seed,
      cast: seed.cast.map((member, i) =>
        i === 0 ? { ...member, texting: { case: 'shouty' } } : member
      ),
    };
    const parsed = storyTemplateSchema.parse(stored);
    expect(parsed.cast[0].texting).toBeUndefined();
    expect(parsed.cast[1].texting).toEqual(seed.cast[1].texting);
  });

  it('gives every seed person a profile, no two alike in a story, and no adult slang', () => {
    const sides = [
      ...Object.values(SEED_STORIES),
      ...Object.values(DUET_PREMISES).flatMap((p) => [p.a, p.b]),
    ];
    for (const side of sides) {
      const looks = side.cast.map((m) =>
        JSON.stringify([m.texting.case, m.texting.punctuation, m.texting.samples])
      );
      expect(new Set(looks).size).toBe(looks.length);
      for (const member of side.cast) {
        if (/\b(mom|dad|manager|teacher|boss)\b/i.test(member.relationshipType)) {
          expect(member.texting.abbreviations).toBe('never');
          expect(member.texting.slang).toEqual([]);
          expect(member.texting.case).toBe('normal capitals');
        }
      }
    }
  });
});

describe('the seeds, revised to the current rules', () => {
  const sides = [
    ...Object.entries(SEED_STORIES).map(([slug, story]) => [slug, story] as const),
    ...Object.entries(DUET_PREMISES).flatMap(([slug, p]) => [
      [`${slug} a`, p.a] as const,
      [`${slug} b`, p.b] as const,
    ]),
  ];
  const adult = /\b(mom|dad|manager|teacher|boss|aunt|coach)\b/i;

  it('carry the current version on every profile', () => {
    for (const [, side] of sides) {
      for (const member of side.cast) expect(member.texting.version).toBe(TEXTING_VERSION);
    }
  });

  it('have young girls texting young: lowercase, and nobody but adults in normal capitals', () => {
    for (const [slug, side] of sides) {
      for (const member of side.cast) {
        if (adult.test(member.relationshipType)) continue;
        // Marcus, the polished student council president, is the one teen
        // whose personality is the capitals.
        if (member.name === 'Marcus') continue;
        expect([slug, member.name, member.texting.case]).not.toContain('normal capitals');
      }
    }
  });

  it('sign off "Love, Mom" once at most, and lean on "wait" nowhere', () => {
    const all = JSON.stringify(sides.map(([, side]) => side.cast.map((m) => m.texting)));
    expect(all.match(/Love, Mom/g) ?? []).toHaveLength(1);
    expect(all).not.toMatch(/\bwait\b/i);
  });
});

describe('merging two of the same person', () => {
  it('keeps a texting profile whichever row survives, and never replaces the survivor’s', () => {
    expect(mergedVoiceProfile([{ tone: 'dry' }, { texting: DRY }])).toEqual({
      tone: 'dry',
      texting: DRY,
    });
    expect(mergedVoiceProfile([{ texting: HYPE }, { texting: DRY }])).toEqual({ texting: HYPE });
    expect(mergedVoiceProfile([null, { tone: 'warm' }])).toEqual({ tone: 'warm' });
    expect(mergedVoiceProfile([null, null])).toBeNull();
  });

  it('has fixtures that differ from each other', () => {
    const looks = FIXTURE_TEXTING.map((t) => JSON.stringify(t));
    expect(new Set(looks).size).toBe(FIXTURE_TEXTING.length);
  });
});

describe('which rules a profile was written to', () => {
  const raw = {
    ...DRY,
    emoji: [] as string[],
    words: ['lol'],
    slang: [] as string[],
    samples: ['lol ok', 'wait no'],
  };

  it('stamps every profile a writer answers as current', () => {
    const written = writtenTextingSchema.parse(raw);
    expect(written?.version).toBe(TEXTING_VERSION);
    expect(textingIsCurrent(written)).toBe(true);
    // As stored, it reads back the same, version and all.
    expect(readTexting(written)).toEqual(written);
  });

  it('reads a profile from before versions, and knows it is not current', () => {
    expect(readTexting(DRY)).toEqual(DRY);
    expect(textingIsCurrent(DRY)).toBe(false);
    expect(textingIsCurrent({ ...DRY, version: 1 })).toBe(false);
    expect(textingIsCurrent(null)).toBe(false);
    expect(TEXTING_VERSION).toBe(2);
  });

  it('never shows the version to a model', () => {
    const current = { ...DRY, version: TEXTING_VERSION };
    expect(renderTexting(current)).toEqual(renderTexting(DRY));
  });

  it('gives a merged person a current profile over an old one, never an old over theirs', () => {
    const current = { ...HYPE, version: TEXTING_VERSION };
    expect(mergedVoiceProfile([{ tone: 'dry', texting: DRY }, { texting: current }])).toEqual({
      tone: 'dry',
      texting: current,
    });
    expect(mergedVoiceProfile([{ texting: current }, { texting: DRY }])).toEqual({
      texting: current,
    });
    // A survivor with none takes a current one over an old one listed first.
    expect(mergedVoiceProfile([{ tone: 'warm' }, { texting: DRY }, { texting: current }])).toEqual({
      tone: 'warm',
      texting: current,
    });
    // With only old ones, the first; the survivor's own old one stays.
    expect(mergedVoiceProfile([{ tone: 'warm' }, { texting: DRY }, { texting: MOM }])).toEqual({
      tone: 'warm',
      texting: DRY,
    });
    expect(mergedVoiceProfile([{ texting: MOM }, { texting: DRY }])).toEqual({ texting: MOM });
  });
});
