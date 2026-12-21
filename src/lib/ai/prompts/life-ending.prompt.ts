import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { NO_DASHES_RULE } from '../noDashes';
import { ENDING_CHOICES, ENDING_LIMITS } from '@/lib/life/ending';
import { BARS, type Bars } from '@/lib/life/deal/types';
import type { LifeSheet } from '@/lib/life/deal/sheet';
import type { LifeEndReason } from '@/lib/life/life-end';
import type { LifeFact } from '@/lib/life/play';
import { LIFE_STAGES, stageAges } from '@/lib/life/stages';
import { LIFE_SAFETY, TWIST_RULE } from './life-play.prompt';

/**
 * The life ending writer (the life game, unit B3): the page a finished life
 * is given. Its own prompt, never the story ending's. It is shown the life's
 * sheet, each stage's summary, what is permanently true, the choices that
 * mattered (numbered, to pick three from) and how it ended. Who was closest
 * and the final bars are the server's facts, not its to decide.
 */
export type LifeEndingVars = {
  sheet: LifeSheet;
  reason: LifeEndReason;
  /** The age reached. */
  age: number;
  bars: Bars;
  twistRevealed: boolean;
  summaries: Array<{ stage: number; text: string }>;
  facts: LifeFact[];
  /** The last situation and what it came to, in a line each. */
  last: { headline: string | null; line: string | null };
  /** The choices to pick three from, numbered from 1 in this order. */
  candidates: Array<{ label: string; line: string; age: number }>;
  /** Who was closest at the end. */
  closest: { name: string; relationship: string | null; died: boolean } | null;
  /** Everyone in the life who had died before the character. */
  dead: Array<{ name: string; relationship: string | null; diedAtAge: number }>;
  /** Why the writing before this one was thrown away, in our words. */
  refused?: string;
};

export const lifeEndingOutputSchema = z.object({
  title: z
    .string()
    .describe(
      `A title for the life, lowercase, under ${ENDING_LIMITS.title} characters: "the girl who left dayton".`
    ),
  summary: z
    .string()
    .describe(
      `The life in exactly three sentences, second person, past tense, under ${ENDING_LIMITS.summary} characters.`
    ),
  ambitionMet: z
    .boolean()
    .describe('Whether the ambition they were dealt was met, judged honestly from what happened.'),
  ambitionLine: z
    .string()
    .describe(
      `One lowercase line on why it was or was not, under ${ENDING_LIMITS.line} characters, to "you".`
    ),
  keyChoices: z
    .array(z.number().int())
    .describe(
      `The numbers of the ${ENDING_CHOICES} choices under "Choices that mattered" that most made this life what it was.`
    ),
  cause: z
    .string()
    .describe(
      `How it ended, as one plain lowercase phrase under ${ENDING_LIMITS.line} characters, nothing described: "in your sleep, at 84".`
    ),
  line: z
    .string()
    .describe(
      `The whole life in one lowercase line under ${ENDING_LIMITS.line} characters, to "you", the kind someone would repeat: "you never left ohio, and never wanted to".`
    ),
});

export type LifeEndingOutput = z.infer<typeof lifeEndingOutputSchema>;

const REASONS: Record<LifeEndReason, string> = {
  old_age: 'They died of old age.',
  health: 'Their health gave out, before old age.',
  accident: 'They died suddenly, of what the last choice led to, before old age.',
};

const level = (value: number) =>
  value >= 75 ? 'high' : value >= 45 ? 'middling' : value >= 20 ? 'low' : 'very low';

const SYSTEM = [
  'You write the last page of a life the reader has just finished living.',
  '',
  'The reader played one made-up person from 16 to the end. You are given the',
  'life as it went. Write to "you": the reader was the character. Past tense.',
  'Dry, specific and on their side, the way a good obituary written by a',
  'friend would be: no moral, no lesson, no consolation, nothing that did not',
  'happen.',
  '',
  '- title: what this life would be called.',
  '- summary: exactly three sentences. Where they started, what they did with',
  '  it, where it left them.',
  '- ambitionMet and ambitionLine: the ambition they were dealt at 16 is on the',
  '  sheet. Judge it honestly from "True so far" and the stages: met only if',
  '  the life really got there. The line says why, plainly.',
  `- keyChoices: the numbers of exactly ${ENDING_CHOICES} of the choices listed, the ones the`,
  '  life turned on.',
  '- cause: how it ended, one plain phrase. Never described, never violent,',
  '  never a method. For old age, something like "in your sleep, at 84".',
  '- line: the life in one line.',
  '',
  'Use the names as given. Anyone under "Had died" died before the character.',
  'Never a number for a bar, never the word for a bar.',
  '',
  ...LIFE_SAFETY,
  '',
  ...TWIST_RULE,
  'When the twist never came out, no field may say it.',
  '',
  NO_DASHES_RULE,
].join('\n');

export const lifeEndingPrompt: PromptSpec<LifeEndingVars, LifeEndingOutput> = {
  name: 'life.ending',
  stage: 'consequence',
  schema: lifeEndingOutputSchema,

  render: (vars) => {
    const { sheet } = vars;
    return {
      system: SYSTEM,
      prompt: [
        '## Who they were',
        `Name: ${sheet.name}`,
        `Age: ${vars.age}`,
        `Hometown: ${sheet.hometown.city}, ${sheet.hometown.state}`,
        `At 16: ${sheet.premise}`,
        `Family: ${sheet.family.label}. ${sheet.family.text}`,
        `Gift: ${sheet.gift.label}. ${sheet.gift.text}`,
        `Ambition: ${sheet.ambition.label}. ${sheet.ambition.text}`,
        vars.twistRevealed
          ? `The twist, which came out in their life: ${sheet.twist.label}. ${sheet.twist.text}`
          : `The twist, which never came out (the reader was only teased, "${sheet.twist.tease}"): ${sheet.twist.label}. ${sheet.twist.text}`,
        '',
        '## How it ended',
        `${REASONS[vars.reason]} They were ${vars.age}.`,
        ...(vars.last.headline ? [`The last situation: ${vars.last.headline}`] : []),
        ...(vars.last.line ? [`What it came to: ${vars.last.line}`] : []),
        '',
        '## Where it left them',
        ...BARS.map((bar) => `${bar}: ${level(vars.bars[bar])}`),
        vars.closest
          ? `Closest at the end: ${vars.closest.name}${vars.closest.relationship ? ` (${vars.closest.relationship})` : ''}${vars.closest.died ? ', who had died before them' : ''}.`
          : 'Nobody was close at the end.',
        '',
        ...(vars.dead.length
          ? [
              '## Had died',
              ...vars.dead.map(
                (person) =>
                  `- ${person.name}${person.relationship ? `, ${person.relationship}` : ''}: when ${sheet.name} was ${person.diedAtAge}`
              ),
              '',
            ]
          : []),
        ...(vars.summaries.length
          ? [
              '## The stages',
              ...vars.summaries.map(({ stage, text }) => {
                const ages = LIFE_STAGES.find((s) => s.stage === stage);
                return `Ages ${ages ? stageAges(ages) : stage}: ${text}`;
              }),
              '',
            ]
          : []),
        ...(vars.facts.length
          ? ['## True so far', ...vars.facts.map((fact) => `- (at ${fact.age}) ${fact.text}`), '']
          : []),
        '## Choices that mattered',
        ...(vars.candidates.length
          ? vars.candidates.map(
              (choice, i) => `${i + 1}. (at ${choice.age}) "${choice.label}": ${choice.line}`
            )
          : ['(none recorded)']),
        '',
        ...(vars.refused ? [`Your last writing was thrown away: ${vars.refused}`] : []),
        'Write the page.',
      ].join('\n'),
    };
  },
};
