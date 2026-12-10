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

/** The most each free-text field holds, and how many of each list. */
const LIMITS = {
  punctuation: 80,
  feelings: 120,
  item: 24,
  emoji: 16,
  emojiCount: 3,
  words: 3,
  slang: 2,
  samples: 3,
} as const;

const DESCRIBED = {
  punctuation:
    'Their punctuation in a few words: "none", "periods, which read cold", "trails off with …", "?? when impatient".',
  length: 'How long one of their texts usually is.',
  abbreviations:
    'How much they abbreviate ("wbu", "idk", "rn", "ngl", "lmk", "omw", "fr", "nvm", "bc"). A parent, a teacher, a boss or a formal person: never.',
  emoji: 'The 1 to 3 emoji they actually use. Empty if they never do.',
  words:
    'Up to 3 go-to words or fillers, plain and American ("literally", "wait", "ok but", "lol", "lmao", "omg", "honestly"). Never slang soup.',
  slang:
    'Up to 2 slang words that are theirs, a verbal tic they use in some of their texts ("gang", "bro", "dude", "girl", "deadass"). Empty for most people, always empty for adults.',
  feelings:
    'How feelings show over text, in a few words: "goes quiet", "one-word replies", "over-explains", "a paragraph", "jokes it off".',
  samples:
    '2 or 3 short texts in their voice, one message each, about nothing in this story, naming nobody.',
} as const;

/** A profile as stored and as read: every limit held. */
export const textingSchema = z.object({
  case: z.enum(TEXTING_CASES),
  punctuation: z.string().min(1).max(LIMITS.punctuation).describe(DESCRIBED.punctuation),
  shape: z.enum(TEXTING_SHAPES),
  length: z.enum(TEXTING_LENGTHS).describe(DESCRIBED.length),
  abbreviations: z.enum(TEXTING_ABBREVIATIONS).describe(DESCRIBED.abbreviations),
  emoji: z
    .array(z.string().min(1).max(LIMITS.emoji))
    .max(LIMITS.emojiCount)
    .describe(DESCRIBED.emoji),
  emojiHowOften: z.enum(TEXTING_EMOJI),
  words: z.array(z.string().min(1).max(LIMITS.item)).max(LIMITS.words).describe(DESCRIBED.words),
  slang: z.array(z.string().min(1).max(LIMITS.item)).max(LIMITS.slang).describe(DESCRIBED.slang),
  feelings: z.string().min(1).max(LIMITS.feelings).describe(DESCRIBED.feelings),
  samples: z
    .array(z.string().min(1).max(TEXTING_SAMPLE_MAX_CHARS))
    .min(2)
    .max(LIMITS.samples)
    .describe(DESCRIBED.samples),
});

/** A cut to `max` characters, trimmed. */
function cut(text: string, max: number): string {
  return text.trim().slice(0, max).trim();
}

/** A list's items trimmed and cut, the empty ones dropped, at most `count`. */
function cutAll(items: string[], max: number, count: number): string[] {
  return items
    .map((item) => cut(item, max))
    .filter(Boolean)
    .slice(0, count);
}

/**
 * A writer's profile held to the limits: long text cut, extra items dropped.
 * Undefined when what's left still isn't a profile (fewer than two samples, an
 * empty field), so the person is given one later (`texting-voices.service.ts`)
 * rather than the whole story failing for it.
 */
export function clampTexting(raw: {
  case: TextingProfile['case'];
  punctuation: string;
  shape: TextingProfile['shape'];
  length: TextingProfile['length'];
  abbreviations: TextingProfile['abbreviations'];
  emoji: string[];
  emojiHowOften: TextingProfile['emojiHowOften'];
  words: string[];
  slang: string[];
  feelings: string;
  samples: string[];
}): TextingProfile | undefined {
  const parsed = textingSchema.safeParse({
    ...raw,
    punctuation: cut(raw.punctuation, LIMITS.punctuation),
    emoji: cutAll(raw.emoji, LIMITS.emoji, LIMITS.emojiCount),
    words: cutAll(raw.words, LIMITS.item, LIMITS.words),
    slang: cutAll(raw.slang, LIMITS.item, LIMITS.slang),
    feelings: cut(raw.feelings, LIMITS.feelings),
    samples: cutAll(raw.samples, TEXTING_SAMPLE_MAX_CHARS, LIMITS.samples),
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * A profile as a writer answers it, in structured output: every field required
 * and described, but no length or count limits, which a model can overshoot.
 * What comes back is held to them by `clampTexting`, and one that can't be is
 * dropped (undefined), never failing the story it came with.
 */
export const writtenTextingSchema = z
  .object({
    case: z.enum(TEXTING_CASES),
    punctuation: z.string().describe(DESCRIBED.punctuation),
    shape: z.enum(TEXTING_SHAPES),
    length: z.enum(TEXTING_LENGTHS).describe(DESCRIBED.length),
    abbreviations: z.enum(TEXTING_ABBREVIATIONS).describe(DESCRIBED.abbreviations),
    emoji: z.array(z.string()).describe(DESCRIBED.emoji),
    emojiHowOften: z.enum(TEXTING_EMOJI),
    words: z.array(z.string()).describe(DESCRIBED.words),
    slang: z.array(z.string()).describe(DESCRIBED.slang),
    feelings: z.string().describe(DESCRIBED.feelings),
    samples: z.array(z.string()).describe(DESCRIBED.samples),
  })
  .transform(clampTexting);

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

/** Every word of a profile, for moderation. */
export function textingText(profile: TextingProfile): string {
  return [
    profile.punctuation,
    ...profile.emoji,
    ...profile.words,
    ...profile.slang,
    profile.feelings,
    ...profile.samples,
  ].join('\n');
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
    `  Sounds like (style only; never send these exact texts): ${profile.samples.map((s) => `"${s}"`).join(' / ')}`,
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
  '- Slang is a person\'s own tic ("gang", "bro", "dude", "girl", "deadass"), at',
  '  most two words, and only for someone who would really talk like that. Most',
  '  people have none. Never trends, memes or brands.',
  '- No two people in the story text alike: different case, punctuation, emoji',
  '  or shape.',
  '- The samples are two or three short texts in their voice, about anything',
  '  but this story, naming nobody: "nah gang, wbu?", "lol ok", "Ok. Call me',
  '  when you get there. Love, Mom".',
  '- Mild swearing at most, in the profile and the samples. No slurs, nothing',
  '  sexual, nothing cruel.',
];
