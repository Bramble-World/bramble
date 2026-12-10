import { z } from 'zod';
import { readTexting, writtenTextingSchema } from '@/lib/voices/texting';

/**
 * A story in the shared pool, before it is anyone's.
 *
 * Every storyline, character and person belongs to one player, and that is the
 * whole tenancy guarantee (invariants.md §3). So the pool does not hold
 * storylines: it holds these, and a template is copied into the player's own
 * rows when it is assigned (`instantiateTemplate`). Nothing in a copy points
 * back at the author.
 *
 * The same shape is what the rewrite prompt writes, and what a seed file holds,
 * so a seed can never be anything a generated story could not.
 *
 * Nullable rather than optional, for structured output; see turn.prompt.ts.
 */

export const TEMPLATE_PRONOUNS = ['he', 'she', 'they'] as const;

/** The card's one-line hook. */
export const HOOK_MAX_CHARS = 90;
/** Each opening line fits on one or two lines at 34 pt. */
export const OPENING_LINE_MAX_CHARS = 40;

/**
 * Whether a template's names and places are made up (the pool: nobody may tell
 * whose past it was) or the ones it was given (a `chatgpt` story, written for
 * the player whose life it is). The shape is the same; only what the model is
 * told about names differs.
 */
type Names = 'invented' | 'given';

const NAME_RULE: Record<Names, string> = {
  invented: 'A first name, invented. Never a name from the source.',
  given: 'Their first name, exactly as the source gives it.',
};

const SETTING_RULE: Record<Names, string> = {
  invented: 'Where and when, in a sentence. Invented, never the source.',
  given: 'Where and when, in a sentence.',
};

/**
 * Whether the schema is a writer's answer (`written`: every cast member's
 * `texting` asked for, as structured output needs every field, then held to
 * its limits, and dropped rather than failing the story when it can't be) or
 * a template as stored (`stored`: `texting` may be missing or unreadable, as in
 * templates written before it, and reads as none). Either way a cast member
 * without one has their person given one later (`texting-voices.service.ts`).
 */
type Mode = 'written' | 'stored';

const castMemberSchema = (names: Names, mode: Mode) =>
  z.object({
    name: z.string().min(1).max(40).describe(NAME_RULE[names]),
    pronouns: z.enum(TEMPLATE_PRONOUNS),
    relationshipType: z
      .string()
      .min(1)
      .max(40)
      .describe('Who they are to you, in two or three words: "your older sister", "your ex".'),
    role: z.enum(['supporting', 'antagonist']),
    description: z
      .string()
      .min(1)
      .describe('One or two sentences: who they are, as the story needs.'),
    want: z.string().min(1).describe('What they are after in this story.'),
    avoids: z.string().min(1).describe('What they will not do or say, or are hiding.'),
    voiceTone: z.string().nullable().describe('How they talk, briefly. Null if unremarkable.'),
    texting:
      mode === 'written'
        ? writtenTextingSchema.describe('How they text, in every story they are in.')
        : // Missing or unreadable reads as none: the person is given one later.
          z
            .unknown()
            .optional()
            .transform((value) => readTexting(value) ?? undefined),
    closeness: z.string().nullable().describe('How close you two are when the story starts.'),
    tension: z.string().nullable().describe('What is unresolved between you when it starts.'),
  });

function templateSchema(names: Names, mode: Mode) {
  return z.object({
    title: z.string().min(1).max(60).describe('Lowercase, a few words: "the night before".'),
    hook: z
      .string()
      .min(1)
      .max(HOOK_MAX_CHARS)
      .describe(
        'One line for the "next story" card: the setting and the situation, lowercase. Never what happens in the opening.'
      ),
    openingLines: z
      .array(
        z
          .string()
          .min(1)
          .max(OPENING_LINE_MAX_CHARS)
          .refine((line) => line === line.toLowerCase(), 'Opening lines are lowercase')
      )
      .length(3)
      .describe(
        `Three short lines shown one at a time before the story starts, from the opening: the last of them is the moment it begins. Lowercase, at most ${OPENING_LINE_MAX_CHARS} characters each. They build suspense and give away nothing past the first beat.`
      ),
    setting: z.string().min(1).describe(SETTING_RULE[names]),
    tone: z.string().min(1).describe('The register to play it in: "tender and a little absurd".'),
    self: z.object({
      description: z.string().min(1).describe('Who "you" are in this story, in a sentence or two.'),
      want: z.string().min(1),
      avoids: z.string().min(1),
    }),
    cast: z.array(castMemberSchema(names, mode)).min(1).max(3),
    opening: z
      .array(
        z.object({
          title: z.string().min(1).max(80),
          description: z.string().min(1).describe('What happened, in a sentence or two.'),
          engagementScore: z.number().int().min(1).max(10),
        })
      )
      .min(2)
      .max(3)
      .describe('What has already happened when the story starts, oldest first. The last is now.'),
    background: z
      .array(z.string().min(1))
      .max(6)
      .describe('Things that are true and shape the story, but are never stated outright.'),
  });
}

/** A pool story: every name and place invented. As stored, and as a seed is written. */
export const storyTemplateSchema = templateSchema('invented', 'stored');

/** A `chatgpt` story: the people keep the names ChatGPT gave. As stored. */
export const personalTemplateSchema = templateSchema('given', 'stored');

/** A pool story as a writer answers it (`pool.rewrite`, `duet.write`): every texting profile given. */
export const writtenStoryTemplateSchema = templateSchema('invented', 'written');

/** A `chatgpt` story as a writer answers it (`personal.rewrite`, `story.recast`). */
export const writtenPersonalTemplateSchema = templateSchema('given', 'written');

export type StoryTemplate = z.infer<typeof storyTemplateSchema>;

/** A template as a writer answers it, every cast member's texting given. */
export type WrittenStoryTemplate = z.infer<typeof writtenStoryTemplateSchema>;

/**
 * Every piece of a template's text, in one string.
 *
 * What the moderation check reads, and what the tests search for words from an
 * answer. A field added to the schema and left out here would be the one field
 * nothing checks, so it walks the parsed value rather than naming fields.
 */
export function templateText(template: StoryTemplate): string {
  const parts: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'string') parts.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(template);
  return parts.join('\n');
}
