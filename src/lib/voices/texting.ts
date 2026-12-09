import { z } from 'zod';

/**
 * How one person texts: a short, concrete profile the beat writer follows every
 * time they text, DM, email or leave a note (2026-12-09, the product owner's
 * call: "the talking style and texting style of the characters to match their
 * personalities and lean American youth").
 *
 * Stored on `persons.voiceProfile.texting`, so a person texts the same way in
 * every story they're in (a recast reuses the person, and with them this).
 * Written by the story writers for each cast member (`TEXTING_RULES`), copied
 * onto a person only when they have none (`copyTemplate`), and generated once
 * for anyone still without one (`voice.texting`, `texting-voices.service.ts`).
 *
 * Fictional character data: written by a model for a story, never learned from
 * anyone's messages. It is never logged, never sent to analytics and never
 * returned by the API (`personView` leaves `voiceProfile` out).
 *
 * Nullable or required throughout, never optional, for structured output; see
 * turn.prompt.ts. The labels are what the beat writer reads, so they are words.
 */

export const TEXTING_CASES = [
  'all lowercase',
  'lowercase, caps for emphasis',
  'normal capitals',
] as const;

export const TEXTING_SHAPES = ['one text at a time', 'bursts of 2 to 4 short texts'] as const;

export const TEXTING_LENGTHS = ['a few words', 'a sentence or two', 'long'] as const;

/** Text abbreviations ("wbu", "idk", "rn", "ngl", "lmk", "omw"), which are not slang. */
export const TEXTING_ABBREVIATIONS = ['a lot', 'some', 'never'] as const;

export const TEXTING_EMOJI = ['never', 'rarely', 'a lot'] as const;

/** One text in a sample: a lock screen's worth. */
export const TEXTING_SAMPLE_MAX_CHARS = 120;

export const textingSchema = z.object({
  case: z.enum(TEXTING_CASES),
  punctuation: z
    .string()
    .min(1)
    .max(80)
    .describe(
      'Their punctuation in a few words: "none", "periods, which read cold", "trails off with …", "?? when impatient".'
    ),
  shape: z.enum(TEXTING_SHAPES),
  length: z.enum(TEXTING_LENGTHS).describe('How long one of their texts usually is.'),
  abbreviations: z
    .enum(TEXTING_ABBREVIATIONS)
    .describe(
      'How much they abbreviate ("wbu", "idk", "rn", "ngl", "lmk", "omw", "fr", "nvm", "bc"). A parent, a teacher, a boss or a formal person: never.'
    ),
  emoji: z
    .array(z.string().min(1).max(16))
    .max(3)
    .describe('The 1 to 3 emoji they actually use. Empty if they never do.'),
  emojiHowOften: z.enum(TEXTING_EMOJI),
  words: z
    .array(z.string().min(1).max(24))
    .max(3)
    .describe(
      'Up to 3 go-to words or fillers, plain and American ("literally", "wait", "ok but", "lol", "lmao", "omg", "honestly"). Never slang soup.'
    ),
  slang: z
    .array(z.string().min(1).max(24))
    .max(2)
    .describe(
      'Up to 2 slang words that are theirs, a verbal tic they use again and again ("gang", "bro", "dude", "bestie", "girl", "lowkey", "deadass"). Empty for most people, always empty for adults.'
    ),
  feelings: z
    .string()
    .min(1)
    .max(120)
    .describe(
      'How feelings show over text, in a few words: "goes quiet", "one-word replies", "over-explains", "a paragraph", "jokes it off".'
    ),
  samples: z
    .array(z.string().min(1).max(TEXTING_SAMPLE_MAX_CHARS))
    .min(2)
    .max(3)
    .describe('2 or 3 short texts in their voice, one message each, about nothing in this story.'),
});

export type TextingProfile = z.infer<typeof textingSchema>;

/**
 * A stored profile, or null when there is none or it can't be read. Old voice
 * profiles (`vocabulary`, `tone`, `quirks`, `sampleTurns`) have no `texting`,
 * and a shape this build can't read is the same as none: the beat goes without
 * and the person is given a new one.
 */
export function readTexting(value: unknown): TextingProfile | null {
  if (value === null || value === undefined) return null;
  const parsed = textingSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

type StoredVoice = { texting?: unknown } & Record<string, unknown>;

/**
 * The first voice profile of a group of people being merged into one (the
 * survivor's first), with the first readable texting profile among them when
 * that one has none: Maya keeps texting like Maya, whichever row survives.
 */
export function mergedVoiceProfile<P extends StoredVoice>(
  profiles: Array<P | null | undefined>
): P | null {
  const base = profiles.find((p): p is P => p !== null && p !== undefined) ?? null;
  const texting = profiles.map((p) => readTexting(p?.texting)).find((t) => t !== null) ?? null;
  if (!texting || (base && readTexting(base.texting))) return base;
  return { ...(base ?? {}), texting } as P;
}

/** `"a", "b"`, each in quotes. */
function quoted(items: string[]): string {
  return items.map((item) => `"${item}"`).join(', ');
}

/**
 * How a profile reads in a beat writer's `## Cast`: one line for the habits,
 * one for the samples. Indented to sit under the cast member's own line.
 */
export function renderTexting(profile: TextingProfile): string[] {
  const emoji =
    profile.emojiHowOften === 'never' || profile.emoji.length === 0
      ? 'never uses emoji'
      : `emoji ${profile.emojiHowOften} (${profile.emoji.join(' ')})`;
  const habits = [
    profile.case,
    profile.punctuation,
    `${profile.shape}, ${profile.length}`,
    profile.abbreviations === 'never'
      ? 'never abbreviates'
      : `abbreviates ${profile.abbreviations === 'a lot' ? 'a lot' : 'sometimes'}`,
    emoji,
    ...(profile.words.length ? [`says ${quoted(profile.words)}`] : []),
    ...(profile.slang.length ? [`their own slang ${quoted(profile.slang)}`] : []),
    `feelings: ${profile.feelings}`,
  ];
  return [
    `  Texts: ${habits.join('; ')}.`,
    `  Sounds like: ${profile.samples.map((s) => `"${s}"`).join(' / ')}`,
  ];
}

/**
 * What a story writer is told about the texting profile it writes for each
 * cast member. Shared by every writer (`pool.rewrite`, `personal.rewrite`,
 * `duet.write`, `story.recast`) and the profile generator (`voice.texting`), so
 * a profile means the same thing wherever it was written.
 */
export const TEXTING_RULES = [
  'How each person texts (texting): concrete and short, and it fits who they',
  'are: their personality, their age and what they are to you. Everyone is',
  'American ("mom", "college", "junior year", "favorite").',
  '- Make the profile follow from the person. An anxious over-explainer writes',
  '  full sentences and says "sorry" and "wait" a lot. A dry best friend: "lol",',
  '  "ok", no emoji. A chaotic friend: bursts, caps for emphasis, "💀". A mom:',
  '  normal capitals, periods, a thumbs up, signs off "Love, Mom". A crush who is',
  '  hard to read: short, "haha", slow to answer. A teacher or a boss: formal.',
  '- Adults text like American adults, never like teens: normal capitals, no',
  '  abbreviations, no slang.',
  '- Abbreviations ("wbu", "idk", "rn", "ngl", "lmk", "omw") are ordinary texting,',
  '  not slang; say how much each person uses them.',
  '- Slang is a person\'s own tic ("gang", "bro", "dude", "bestie", "lowkey"), at',
  '  most two words, and only for someone who would really talk like that. Most',
  '  people have none. Never trends, memes or brands.',
  '- No two people in the story text alike: different case, punctuation, emoji',
  '  or shape.',
  '- The samples are two or three short texts in their voice, about anything',
  '  but this story: "nah gang, wbu?", "lol ok", "Ok. Call me when you get there.',
  '  Love, Mom".',
];
