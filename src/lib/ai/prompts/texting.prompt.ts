import { z } from 'zod';
import { PromptSpec } from '../prompt';
import {
  renderTexting,
  TEXTING_RULES,
  writtenTextingSchema,
  type TextingProfile,
} from '@/lib/voices/texting';
import { shortId } from './short-ids';

/**
 * How people text, for anyone in a story who has no texting profile yet: the
 * people of stories written before profiles existed (`texting-voices.service.ts`,
 * once per person, after a beat, and the `backfill-texting-voices` script),
 * and anyone whose profile is from before the current rules (`TEXTING_VERSION`),
 * rewritten from it the same way.
 * Small and cheap on purpose: a few labels and samples per person, at low
 * effort and at flex.
 */

export type TextingPersonVars = {
  /** A person's or a cast member's id; shown shortened, and answered by. */
  id: string;
  name: string;
  pronouns: 'he' | 'she' | 'they' | null;
  /** What they are to the reader ("your mom"), or null when the story doesn't say. */
  toYou: string | null;
  description: string | null;
  /** The story's own note on how they talk, if any. */
  voiceTone: string | null;
  /**
   * Their profile from before the current rules (`textingIsCurrent`), when
   * this is a rewrite: kept where it's theirs, so they still sound like
   * themselves. Optional so a caller with nobody to rewrite needn't say.
   */
  before?: TextingProfile | null;
};

export type TextingVars = {
  title: string;
  tone: string | null;
  setting: string | null;
  /** The people to write a profile for. */
  people: TextingPersonVars[];
  /** Everyone else in the story who already texts some way, so nobody texts like them. */
  others: { name: string; texting: TextingProfile }[];
};

export const textingOutputSchema = z.object({
  people: z
    .array(
      z.object({
        id: z.string().describe('The id in brackets under "## Write for".'),
        texting: writtenTextingSchema,
      })
    )
    .describe('One entry for each person under "## Write for".'),
});

export type TextingOutput = z.infer<typeof textingOutputSchema>;

export const textingPrompt: PromptSpec<TextingVars, TextingOutput> = {
  name: 'voice.texting',
  stage: 'voice',
  schema: textingOutputSchema,

  render: ({ title, tone, setting, people, others }) => ({
    system: [
      'You decide how people in an interactive story text. The readers are about 16',
      'to 24, mostly in the US. Another model writes every text these people send,',
      'and follows what you write here every time, in every story they are in.',
      '',
      'For each person, first work out roughly how old they are and their gender,',
      'from the lines below, then write their profile to fit both and who they are.',
      'Someone shown with how they texted before is being rewritten: keep what is',
      'theirs (their emoji, their words, how their feelings show) and make the rest',
      'follow these rules, so they still sound like themselves, only more real.',
      '',
      ...TEXTING_RULES,
    ].join('\n'),
    prompt: [
      `# ${title}`,
      ...(tone ? [`Tone: ${tone}`] : []),
      ...(setting ? [`Setting: ${setting}`] : []),
      '',
      '## Write for',
      ...people.map((person) =>
        [
          `- [${shortId(person.id)}] ${person.name}${person.pronouns ? ` (${person.pronouns})` : ''}${person.toYou ? `, ${person.toYou}` : ''}`,
          ...(person.description ? [`  ${person.description}`] : []),
          ...(person.voiceTone ? [`  How they talk: ${person.voiceTone}`] : []),
          ...(person.before
            ? ['  How they texted before:', ...renderTexting(person.before).map((l) => `  ${l}`)]
            : []),
        ].join('\n')
      ),
      ...(others.length
        ? [
            '',
            '## Already texting this way, so nobody above may text like them',
            ...others.map((other) =>
              [`- ${other.name}`, ...renderTexting(other.texting)].join('\n')
            ),
          ]
        : []),
    ].join('\n'),
  }),
};
