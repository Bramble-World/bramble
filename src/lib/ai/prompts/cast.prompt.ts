import { z } from 'zod';
import { PromptSpec } from '../prompt';
import type { SessionContext } from '@/lib/services/generation/generation.types';
import { shortId } from './short-ids';

/**
 * Judges a story's cast into a TV show's tiers: who the player's life is about.
 *
 * Shown the playthrough the reader lived and the people in it, with what each
 * is to them and, when life state has it, how they feel and what they remember.
 * It says nothing about anyone outside this story: what a judgment does to the
 * tiers a person already holds is code (`src/lib/life/cast.ts`).
 */

export type CastMember = {
  characterId: string;
  name: string;
  /** What they are to the reader: a relationship label, or its meaning. Null if the story never says. */
  toYou: string | null;
  /** How they feel about the reader now, in words (`person_standings.line`). */
  line: string | null;
  /** The one thing they remember the reader for (`person_standings.memory`). */
  memory: string | null;
};

export type CastVars = {
  title: string;
  tone: string | null;
  /** Everyone in the story but the reader. */
  cast: CastMember[];
  session: SessionContext;
};

export const castOutputSchema = z.object({
  cast: z
    .array(
      z.object({
        characterId: z.string().describe('A character id from "## Cast".'),
        tier: z.enum(['main', 'supporting', 'extra']),
      })
    )
    .describe('Every person under "## Cast", once each.'),
});

export type CastOutput = z.infer<typeof castOutputSchema>;

export const castPrompt: PromptSpec<CastVars, CastOutput> = {
  name: 'cast.tiers',
  stage: 'consequence',
  schema: castOutputSchema,

  render: ({ title, tone, cast, session }) => ({
    system: [
      "The reader's stories are episodes of one ongoing life, cast like a TV show.",
      'Sort the people in this story into its cast, as a show would:',
      "- main: the people the reader's life revolves around, who they would come",
      '  back for: a best friend, an ex, a crush, a parent who shapes them, a rival.',
      '  Someone the reader is at war with can be main: conflict brings people back.',
      '- supporting: recurring but secondary, who matter now and then: a coworker,',
      '  a roommate, a friend of a friend.',
      '- extra: there for a scene and never needed again: the janitor who sees',
      '  something, a barista, a stranger at the party.',
      '',
      "Judge by their place in the reader's life and how much the story turned on",
      'them, not by how often they spoke. Most stories have one to three main',
      'characters at most. Name every person under "## Cast" once.',
    ].join('\n'),
    prompt: [
      `# ${title}`,
      tone ? `Register: ${tone}` : null,
      '',
      '## Cast',
      ...cast.map((person) =>
        [
          `- ${shortId(person.characterId)} (${person.name})${person.toYou ? `: ${person.toYou}` : ''}`,
          ...(person.line ? [`  feels: ${person.line}`] : []),
          ...(person.memory ? [`  remembers: ${person.memory}`] : []),
        ].join('\n')
      ),
      '',
      '## The playthrough',
      ...session.turns.map((turn, i) =>
        [
          `### Beat ${i + 1}`,
          `${turn.headline ? `${turn.headline} ` : ''}${turn.narrativeContent}`,
          ...turn.surfaceLines,
          // A reply typed in the reader's own words: that they did, never the words.
          ...(turn.selectedChoiceTyped
            ? ['You texted in your own words.']
            : turn.selectedChoiceLabel
              ? [`You chose: ${turn.selectedChoiceLabel}`]
              : []),
        ].join('\n')
      ),
    ]
      .filter((line) => line !== null)
      .join('\n'),
  }),
};
