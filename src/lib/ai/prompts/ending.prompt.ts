import { z } from 'zod';
import { PromptSpec } from '../prompt';
import type { SessionContext } from '@/lib/services/generation/generation.types';
import { renderAboutReader, renderReader, type ReaderPronouns } from './you';
import type { ReaderCanon } from '@/lib/life/canon';
import { NO_DASHES_RULE } from '../noDashes';
import { TYPED_WORDS_RULES, typedReplyLine } from './typed-reply';

/**
 * The ending page: how a finished story went, written once after its last beat.
 *
 * Shown only this playthrough (the beats the reader lived and the choices they
 * made) and never the storyline's timeline or arc summary, so it can describe
 * nothing they haven't reached. That is what lets it be returned when the arc
 * summary never is.
 */

export type EndingVars = {
  title: string;
  tone: string | null;
  /** Everyone the reader met, by name. */
  people: string[];
  /**
   * What the people the reader picked on the naming screen are to them ("Mae is
   * your crush: you have never been together…"), so the ending page doesn't
   * write a crush as an ex. From `relationshipToReader`; empty for the rest.
   */
  toYou: string[];
  /** The reader's pronouns (`readerPronouns`), null when they gave none: the page is written to them. */
  reader: ReaderPronouns;
  /** What earlier stories established about the reader (`StorylineContext.aboutReader`); null when nothing. */
  aboutReader?: ReaderCanon | null;
  session: SessionContext;
  /**
   * "Your life": also ask for the line the life screen's timeline shows
   * (`endingLifePrompt`). Absent, the prompt is exactly the usual one.
   */
  lifeLine?: boolean;
};

export const endingOutputSchema = z.object({
  title: z
    .string()
    .min(1)
    .max(60)
    .describe('The ending\'s own name, lowercase, a few words: "the train home".'),
  summary: z
    .string()
    .min(1)
    .max(320)
    .describe(
      'Exactly two sentences, lowercase, to "you": how it ended, then what you are left with. Something that happened, never a lesson or a verdict on you.'
    ),
  keyChoices: z
    .array(
      z.object({
        beat: z.number().int().min(1).describe('The number of the beat the choice was made on.'),
        label: z
          .string()
          .min(1)
          .max(70)
          .describe('What was chosen, re-worded as "you …", lowercase, past tense.'),
      })
    )
    .min(1)
    .max(3)
    .describe('The three choices that most decided how it ended, in story order.'),
  storyNights: z
    .number()
    .int()
    .min(1)
    .nullable()
    .describe('How many nights the story spanned, from its clock and dates. Null if unclear.'),
});

export type EndingOutput = z.infer<typeof endingOutputSchema>;

/**
 * The life version's one extra field: how the story went for the reader, for
 * the life screen's timeline ("the wedding · you danced"). Asked in the same
 * call as the ending page, so it costs a few output tokens, not a call.
 */
export const endingLifeOutputSchema = endingOutputSchema.extend({
  line: z
    .string()
    .describe(
      'How this story went for the reader, in under 8 words, lowercase, starting with "you": "you danced", "you finally said it", "you left before the toast". Only what happened in the beats, naming nobody the reader did not meet.'
    ),
});

export type EndingLifeOutput = z.infer<typeof endingLifeOutputSchema>;

/** Rules the life version adds, after the usual ones. */
const LINE_RULES = [
  '- Line: how the story went for the reader, under 8 words, starting with "you":',
  '  the one thing they would say they did. Plain and light: "you danced", "you',
  '  finally said it". Name only people in it, and nothing after the last beat.',
];

export const endingPrompt: PromptSpec<EndingVars, EndingOutput> = {
  name: 'ending.summarise',
  stage: 'consequence',
  schema: endingOutputSchema,

  render: ({ title, tone, people, toYou, reader, aboutReader, session, lifeLine }) => ({
    system: [
      'A story has just ended. Write its ending page.',
      '',
      NO_DASHES_RULE,
      '',
      'Rules:',
      '- Describe only what happened in the beats below. Nothing else is true yet,',
      '  and nothing after the last beat happened.',
      '- Write to the reader as "you", lowercase, plainly. No moral, no "and so".',
      '- The title names this ending, not the story: what it came to.',
      '- Two sentences for the summary: how it ended, then what the reader is left',
      '  with, as something that happened: who is still talking to them, what is',
      '  still on their phone, where they are now.',
      "- Tell it from the reader's side, the way they would tell a friend. Never a",
      '  lesson, a verdict on them, what they should have done or what it all',
      '  meant. A messy story gets a messy ending, said plainly, with nothing',
      '  learned.',
      "- Key choices: the three of the reader's own choices that most decided the",
      '  ending, by the number in its "### Beat N" heading, each re-worded as "you …"',
      '  ("you texted back at 1:48 am", not "Text back"). Only numbered beats have a',
      '  choice; the last beat has none, and no number.',
      '- Count story nights from the clock times and dates on the beats. Null if',
      '  you cannot tell.',
      ...(lifeLine ? LINE_RULES : []),
    ].join('\n'),
    prompt: [
      `# ${title}`,
      tone ? `Register: ${tone}` : null,
      people.length ? `People: ${people.join(', ')}` : null,
      ...toYou,
      '',
      // In the user section, so the system prompt is the same for every reader.
      ...renderReader(reader),
      ...renderAboutReader(aboutReader),
      '## The playthrough',
      // Numbered by position in the playthrough, which is what the server maps
      // a key choice back through. The last beat (the ending, never answered)
      // has no number, so it can't be named as a choice. Numbered like the
      // others, it invited exactly that: it is the beat that decided the most,
      // and naming it alone threw the whole ending away.
      ...session.turns.map((turn, i) =>
        [
          turn.selectedChoiceLabel ? `### Beat ${i + 1}` : '### The last beat',
          `${turn.headline ? `${turn.headline} ` : ''}${turn.narrativeContent}`,
          ...turn.surfaceLines,
          // A reply the reader typed is their words, quoted (typed-reply.ts).
          turn.selectedChoiceTyped && turn.selectedChoiceReply
            ? typedReplyLine(turn.selectedChoiceReply)
            : turn.selectedChoiceLabel
              ? `You chose: ${turn.selectedChoiceLabel}`
              : '(no choice: the story ended here)',
        ].join('\n')
      ),
      // Only with a reply typed in the reader's own words, so every other
      // ending's prompt is unchanged.
      ...(session.turns.some((turn) => turn.selectedChoiceTyped) ? TYPED_WORDS_RULES : []),
    ]
      .filter((line) => line !== null)
      .join('\n'),
  }),
};

/** The ending page and the life screen's line, in one call: for players `LIFE_SCREEN` covers. */
export const endingLifePrompt: PromptSpec<EndingVars, EndingLifeOutput> = {
  ...(endingPrompt as unknown as PromptSpec<EndingVars, EndingLifeOutput>),
  name: 'ending.summarise.life',
  schema: endingLifeOutputSchema,
};
