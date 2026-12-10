import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { renderTexting, TEXTING_RULES, type TextingProfile } from '@/lib/voices/texting';
import { writtenPersonalTemplateSchema, type StoryTemplate } from '@/lib/pool/template';
import { shortId } from './short-ids';
import { TEASER_MAX_CHARS } from '@/lib/life/storyteller';
import { renderAboutReader, renderReader, type ReaderPronouns } from './you';
import type { ReaderCanon } from '@/lib/life/canon';
import { NO_DASHES_RULE } from '../noDashes';

/**
 * Recasts a next story with the reader's own people (unit 2 of the life build).
 *
 * Shown the story as it would be played and the people in the reader's life,
 * with how each feels about them, it says who takes which role and rewrites the
 * story so it fits their history with those people. Whatever it writes is
 * checked in code before anyone plays it (`src/lib/life/recast.ts`); a version
 * with problems is asked for once more, with the problems listed (`problems`).
 */

export type RecastPersonVars = {
  personId: string;
  name: string;
  pronouns: 'he' | 'she' | 'they' | null;
  /** What they are to the reader, as stored ("your best friend"). */
  toYou: string | null;
  tier: 'main' | 'supporting';
  /** How things stand, in words (`describeStanding`), never numbers. */
  standing: string | null;
  line: string | null;
  memory: string | null;
  facts: string[];
  /** How they already text (`persons.voiceProfile.texting`), or null when they have no profile yet. */
  texting: TextingProfile | null;
};

export type RecastVars = {
  story: StoryTemplate;
  /** The reader's own pronouns (their self person's), null when they gave none. */
  reader: ReaderPronouns;
  /** What earlier stories established about the reader (their canon); null when nothing. */
  aboutReader?: ReaderCanon | null;
  people: RecastPersonVars[];
  /** Cast members nobody may replace (in a story for two, the other player's character), by index. */
  fixed: number[];
  /**
   * The person this story was picked for. Cast them. For a repair arc
   * (`focusWhy` `repair`, the default) they're hurt or drifting, and the story
   * is their chance to mend it; for a reconnect (`reconnect`, the player's
   * social standing is low) they reach out after a while apart.
   */
  focus?: string | null;
  focusWhy?: 'repair' | 'reconnect';
  /** What was wrong with the last version, when this is the second try. */
  problems?: string[];
  /** The last version itself, as written (JSON), when this is the second try. */
  previous?: string;
};

export const recastOutputSchema = z.object({
  assignments: z
    .array(
      z.object({
        role: z.number().int().describe('The role\'s number under "## The story\'s cast".'),
        person: z
          .string()
          .nullable()
          .describe(
            'The handle of the person from "## Your people" who takes it, or null to keep the role as it is.'
          ),
      })
    )
    .describe('One entry per role, in order.'),
  story: writtenPersonalTemplateSchema.describe(
    'The whole story, rewritten for the people who took roles. The same roles in the same order.'
  ),
  teaser: z
    .string()
    .nullable()
    .describe(
      `One short line of what's coming, for the card before it starts: lowercase, at most ${TEASER_MAX_CHARS} characters.`
    ),
});

export type RecastOutput = z.infer<typeof recastOutputSchema>;

function renderStory(story: StoryTemplate, fixed: number[]): string[] {
  return [
    `title: ${story.title}`,
    `hook: ${story.hook}`,
    `opening lines: ${story.openingLines.join(' / ')}`,
    `setting: ${story.setting}`,
    `tone: ${story.tone}`,
    `you: ${story.self.description} Wants: ${story.self.want} Avoids: ${story.self.avoids}`,
    '',
    "## The story's cast",
    ...story.cast.map((member, i) =>
      [
        `${i + 1}. ${member.name} (${member.pronouns}), ${member.relationshipType}, ${member.role}${fixed.includes(i) ? ' (FIXED: never recast, keep exactly)' : ''}`,
        `   ${member.description} Wants: ${member.want} Avoids: ${member.avoids}`,
        ...(member.voiceTone ? [`   voice: ${member.voiceTone}`] : []),
        ...(member.texting ? renderTexting(member.texting).map((line) => ` ${line}`) : []),
        ...(member.closeness ? [`   closeness: ${member.closeness}`] : []),
        ...(member.tension ? [`   tension: ${member.tension}`] : []),
      ].join('\n')
    ),
    '',
    '## What has happened when it starts',
    ...story.opening.map((beat) => `- ${beat.title}: ${beat.description}`),
    '',
    '## Background',
    ...story.background.map((line) => `- ${line}`),
  ];
}

export const recastPrompt: PromptSpec<RecastVars, RecastOutput> = {
  name: 'story.recast',
  stage: 'pool',
  schema: recastOutputSchema,

  render: ({ story, reader, aboutReader, people, fixed, focus, focusWhy, problems, previous }) => ({
    system: [
      "The reader's stories are episodes of one ongoing life, cast like a TV show:",
      'the people they care about come back. Recast this next story with them.',
      '',
      NO_DASHES_RULE,
      '',
      'Casting:',
      '- Give a role to someone from "## Your people" only where it makes sense: the',
      "  same kind of relationship (the story's best friend becomes the reader's",
      "  best friend), or a role they could truly play in the reader's life. Never cast",
      '  someone against what they are (a parent as a love interest, a sibling as a',
      '  stranger).',
      '- Main cast first. Supporting cast only for roles nobody in the main cast fits.',
      '- Each person at most once. Never recast a role marked FIXED.',
      '- Fit "## About the reader". A role that is someone the reader lives with',
      '  ("your mom") goes to that person. With a partner, a romantic role goes to',
      '  them, never to someone else; someone else may only be a temptation in a',
      '  story that also casts the partner and is about that mess. Never cast the',
      '  partner as an ex.',
      '- If nobody fits a role, keep it as it is: its name and who it is.',
      '- If nobody fits any role, assign nobody and return the story unchanged except',
      "  where the reader's pronouns need it.",
      '',
      'Rewriting:',
      '- Rewrite whatever the casting touches, everywhere: the cast entry, the hook,',
      '  the opening lines, the setting, who you are, what has happened, the',
      '  background. Write each recast person by their exact name and pronouns.',
      '  No trace of a replaced name may remain.',
      '- Rewrite the `you:` line and every reference to the reader to fit the',
      '  reader\'s pronouns ("## The reader"), whoever you cast.',
      "- Where the story's set-up says otherwise about the reader's love life, home,",
      '  or school or work ("## About the reader"), rewrite that detail to fit.',
      "- Fit the story to the reader's history with them: how they feel, what they",
      '  remember, what they know. Never contradict any of it. A best friend who',
      '  trusts the reader less lately walks in with that.',
      '- Keep the premise, the situation and what is at stake. This is the same',
      "  episode, with the reader's own people in it.",
      '- Keep every length limit: the hook one line, three lowercase opening lines',
      '  of at most 40 characters each that give nothing away past the first beat.',
      '- Never put numbers on feelings; never mention this recasting.',
      '- Keep the texting profile of every role you do not recast, as written. A',
      '  role you give someone from "## Your people" takes how they already text,',
      '  shown under them: copy it exactly, never a new one. Only for someone shown',
      '  without one, write how they would text.',
      '',
      ...TEXTING_RULES,
      '',
      ...(focusWhy === 'reconnect'
        ? [
            'If someone in "## Your people" is marked THIS STORY IS FOR THEM, they and the',
            "reader haven't been close lately: cast them in the role that fits, and let the",
            'story be them reaching out, and the two of them finding their way back, or not.',
          ]
        : [
            'If someone in "## Your people" is marked THIS STORY IS FOR THEM, things are',
            'unresolved between them and the reader: cast them in the role that fits, and',
            'let the story be their chance to mend it, or to break it for good.',
          ]),
      '',
      `Teaser: one short line for the card before the story starts, lowercase, at most ${TEASER_MAX_CHARS}`,
      `characters, like "ivo hasn't forgotten the wedding.". About someone you cast and`,
      'what they remember or feel, when you cast anyone. Name only people you cast;',
      'say what anyone else is to the reader ("your sister"). Never what happens in the opening.',
    ].join('\n'),
    prompt: [
      '# The story',
      ...renderStory(story, fixed),
      '',
      // After the story, so the system prompt is the same for every reader.
      ...renderReader(reader),
      ...renderAboutReader(aboutReader),
      '## Your people',
      ...people.map((person) =>
        [
          `- ${shortId(person.personId)}: ${person.name}${person.pronouns ? ` (${person.pronouns})` : ''}${person.toYou ? `, ${person.toYou}` : ''}, ${person.tier} cast${person.personId === focus ? ' (THIS STORY IS FOR THEM)' : ''}`,
          ...(person.standing ? [`  where you stand: ${person.standing}`] : []),
          ...(person.line ? [`  now: ${person.line}`] : []),
          ...(person.memory ? [`  remembers: ${person.memory}`] : []),
          ...(person.facts.length ? [`  knows: ${person.facts.join('; ')}`] : []),
          ...(person.texting ? renderTexting(person.texting) : []),
        ].join('\n')
      ),
      ...(problems?.length
        ? [
            '',
            ...(previous ? ['## Your last version', previous, ''] : []),
            '## Fix these in your last version',
            ...problems.map((problem) => `- ${problem}`),
            'Write the whole recast again with these fixed, changing nothing else that was right.',
          ]
        : []),
    ].join('\n'),
  }),
};
