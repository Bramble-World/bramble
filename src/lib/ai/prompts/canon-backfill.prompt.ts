import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { CANON_RELATIONSHIPS } from '@/lib/life/canon';
import { READER_WORDS_RULES, renderTypedReply } from './typed-reply';

/**
 * The reader's canon for a player whose stories ended before it existed: one
 * call per player, run once by `src/scripts/backfill-player-canon.ts`. Shown
 * only their finished stories' ending pages (title, summary, the choices that
 * led there) and the people they met in each, so it can establish nothing
 * they didn't reach.
 *
 * It returns where the reader's love life stands now, where they live and with
 * whom, and their school or work, each null when the stories don't say. Where
 * stories disagree (the contradictions the canon exists to stop), the newest
 * wins.
 */

/** Someone the reader met, under a handle the model answers with (`p1`…): never an id. */
export type CanonBackfillPerson = { key: string; name: string; toYou: string | null };

/** One finished story, as its ending page tells it, with the people met in it. */
export type CanonBackfillStory = {
  title: string;
  endingTitle: string;
  summary: string;
  choices: string[];
  people: CanonBackfillPerson[];
};

export type CanonBackfillVars = { stories: CanonBackfillStory[] };

export const canonBackfillOutputSchema = z.object({
  relationship: z
    .enum(CANON_RELATIONSHIPS)
    .nullable()
    .describe(
      "Where the reader's love life stands after the newest story that says: single, seeing_someone or together. Null if no story says."
    ),
  partner: z
    .string()
    .nullable()
    .describe('With seeing_someone or together: who, by their key ("p3"). Null otherwise.'),
  home: z
    .string()
    .nullable()
    .describe(
      'Where and with whom the reader lives, under 12 words, lowercase, starting with a verb and no pronoun for the reader. Null if no story says.'
    ),
  schoolOrWork: z
    .string()
    .nullable()
    .describe(
      'The reader\'s school or work, under 12 words, lowercase and generic, never the name of a school, college, company or place: "high school senior". Null if no story says.'
    ),
  household: z
    .array(
      z.object({
        person: z.string().describe('Their key ("p2").'),
        role: z.string().describe('What they are at home, one or two words: "mom", "roommate".'),
      })
    )
    .describe('Who of the people listed the reader lives with. Empty if no story says.'),
});

export type CanonBackfillOutput = z.infer<typeof canonBackfillOutputSchema>;

export const canonBackfillPrompt: PromptSpec<CanonBackfillVars, CanonBackfillOutput> = {
  name: 'canon.backfill',
  stage: 'consequence',
  schema: canonBackfillOutputSchema,

  render: ({ stories }) => ({
    system: [
      "You read how a reader's finished stories went, and note the facts about the",
      'reader that every later story must keep: their love life, home and school or',
      'work.',
      '',
      'Rules:',
      '- Only what the stories clearly say. Never guess: null when unsure.',
      '- Where stories disagree, the newest story wins.',
      '- One partner at most: the person the newest story leaves the reader with.',
      '  A crush, flirting or a kiss is not a relationship. seeing_someone is dating,',
      '  together is committed. single only when a story says so (a breakup counts).',
      '- home and schoolOrWork are short plain facts, never the drama, and never a',
      '  gendered word for the reader. schoolOrWork stays generic: never the name of',
      '  a school, college, company or place. household is who of the people listed',
      '  the reader lives with.',
      '- Answer people only by their keys.',
      ...READER_WORDS_RULES,
    ].join('\n'),
    prompt: [
      '## Finished stories, newest first',
      ...stories.map((story, i) =>
        [
          `### ${i + 1}: ${story.title}`,
          `ending: ${story.endingTitle}`,
          story.summary,
          // Quoted, as data: an ending's choice can retell a reply the reader
          // typed in their own words (typed-reply.ts).
          ...(story.choices.length
            ? [`what led there, quoted: ${story.choices.map(renderTypedReply).join('; ')}`]
            : []),
          ...(story.people.length
            ? [
                'people met:',
                ...story.people.map((p) => `- ${p.key}: ${p.name}${p.toYou ? `, ${p.toYou}` : ''}`),
              ]
            : []),
        ].join('\n')
      ),
    ].join('\n\n'),
  }),
};
