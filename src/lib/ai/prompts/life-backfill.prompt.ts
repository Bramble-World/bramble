import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { MOOD_WORDS, SOCIAL_WORDS } from '@/lib/life/your-life';
import { NO_DASHES_RULE } from '../noDashes';
import { READER_WORDS_RULES, renderTypedReply } from './typed-reply';

/**
 * "Your life" for a player whose stories ended before it existed: one call per
 * player, run once by `src/scripts/backfill-life.ts`. Shown only their finished
 * stories' ending pages (the title, the two-sentence summary and the choices
 * that led there, all written from what they played), never a story's
 * timeline, so it can describe nothing they didn't reach.
 *
 * It picks a starting word for each of the player's scales, never a number,
 * and a timeline line for each story that needs one.
 */

/** One finished story, as its ending page tells it. */
export type BackfillStory = {
  /** A short handle the model answers with, `s1`, `s2`…: never an id. */
  key: string;
  title: string;
  endingTitle: string;
  summary: string;
  /** The choices that most decided how it ended, as "you …". */
  choices: string[];
  /** Whether the timeline needs a line for it. */
  needsLine: boolean;
};

export type LifeBackfillVars = { stories: BackfillStory[] };

export const lifeBackfillOutputSchema = z.object({
  mood: z
    .string()
    .describe(`How the reader's mood seems lately, one of: ${MOOD_WORDS.join(', ')}.`),
  social: z
    .string()
    .describe(
      `How well liked the reader seems around the people in their stories, one of: ${SOCIAL_WORDS.join(', ')}.`
    ),
  lines: z
    .array(
      z.object({
        story: z.string().describe('The story\'s key, as given ("s1").'),
        line: z
          .string()
          .describe(
            'How it went for the reader, under 8 words, lowercase, starting with "you": "you danced".'
          ),
      })
    )
    .describe('One line for each story marked "needs a line". None for the others.'),
});

export type LifeBackfillOutput = z.infer<typeof lifeBackfillOutputSchema>;

export const lifeBackfillPrompt: PromptSpec<LifeBackfillVars, LifeBackfillOutput> = {
  name: 'life.backfill',
  stage: 'consequence',
  schema: lifeBackfillOutputSchema,

  render: ({ stories }) => ({
    system: [
      "You read how a reader's finished stories went, and note how their life is going.",
      '',
      NO_DASHES_RULE,
      '',
      'Rules:',
      '- Mood: how the reader seems lately, from how their most recent stories went',
      '  and what they chose. Most people are "okay"; pick another word only when',
      '  the stories clearly lean that way.',
      `  One of: ${MOOD_WORDS.join(', ')}.`,
      '- Social standing: how well liked they seem by the people around them: did',
      '  they show up for people, get included, make things better or worse.',
      `  One of: ${SOCIAL_WORDS.join(', ')}.`,
      '- Newer stories count more than older ones. This is everyday life, not a',
      '  diagnosis: keep it light.',
      '- Lines: for each story marked "needs a line", how it went for the reader,',
      '  under 8 words, starting with "you": the one thing they would say they did.',
      '  Plain and light: "you danced", "you finally said it". Only what the story',
      '  says happened, and only people named in it.',
      ...READER_WORDS_RULES,
    ].join('\n'),
    prompt: [
      '## Finished stories, newest first',
      ...stories.map((story) =>
        [
          `### ${story.key}: ${story.title}${story.needsLine ? ' (needs a line)' : ''}`,
          `ending: ${story.endingTitle}`,
          story.summary,
          // Quoted, as data: an ending's choice can retell a reply the reader
          // typed in their own words (typed-reply.ts).
          ...(story.choices.length
            ? [`what led there, quoted: ${story.choices.map(renderTypedReply).join('; ')}`]
            : []),
        ].join('\n')
      ),
    ].join('\n\n'),
  }),
};
