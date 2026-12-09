import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { STORY_WEIGHTS, TEASER_MAX_CHARS } from '@/lib/life/storyteller';
import type { StoryTemplate } from '@/lib/pool/template';
import { renderReader } from './you';
import { NO_DASHES_RULE } from '../noDashes';

/**
 * A story's card for the storyteller (unit 6 of the life build): how heavy it
 * is, and one short line of what's coming that names nobody. Judged once, when
 * the story is ready, and kept on the template (`story_templates.weight`,
 * `.teaser`). The line is checked in code (`cleanTeaser`); one that fails is
 * dropped and the card falls back on the hook.
 */

export type CardVars = { story: StoryTemplate };

export const cardOutputSchema = z.object({
  weight: z
    .enum(STORY_WEIGHTS)
    .describe(
      'light: warm, funny or low-stakes. twist: a secret, a surprise or a mystery; tense, not a crisis. heavy: a crisis at its centre (a betrayal, a breakup, a loss, a family coming apart).'
    ),
  teaser: z
    .string()
    .describe(
      `One short line of what's coming, lowercase, at most ${TEASER_MAX_CHARS} characters. No names: say what people are to the reader ("your ex", "your best friend").`
    ),
});

export type CardOutput = z.infer<typeof cardOutputSchema>;

export const cardPrompt: PromptSpec<CardVars, CardOutput> = {
  name: 'story.card',
  stage: 'card',
  schema: cardOutputSchema,

  render: ({ story }) => ({
    system: [
      "Judge a story in a choose-your-path game, for the game's storyteller, which",
      'follows a heavy story with a lighter one and a light one with a twist.',
      '',
      NO_DASHES_RULE,
      '',
      'weight: how the story will feel to play.',
      '- light: warm, funny, low stakes. A crush, a party, a small mess.',
      '- twist: a secret, a surprise, a mystery, a turn. Tense, but nobody is in real trouble.',
      '- heavy: a crisis at its centre. A betrayal, a breakup, a loss, a family coming apart.',
      '',
      `teaser: the one line shown before it starts, like "your ex has someone new. you know that hoodie."`,
      `- lowercase, one line, at most ${TEASER_MAX_CHARS} characters. Shorter is better.`,
      '- No names at all: the reader has met nobody in it yet. Say what someone is to',
      '  them instead ("your best friend", "your mom").',
      '- The situation, never what happens in the opening.',
    ].join('\n'),
    // A card is judged once per story and shown to whoever plays it, so its
    // teaser never genders the reader. In the user section, as everywhere.
    prompt: [
      ...renderReader(null),
      `title: ${story.title}`,
      `hook: ${story.hook}`,
      `setting: ${story.setting}`,
      `tone: ${story.tone}`,
      `you: ${story.self.description}`,
      'cast:',
      ...story.cast.map((m) => `- ${m.name}, ${m.relationshipType}: ${m.description}`),
      'what has happened when it starts:',
      ...story.opening.map((beat) => `- ${beat.title}: ${beat.description}`),
    ].join('\n'),
  }),
};
