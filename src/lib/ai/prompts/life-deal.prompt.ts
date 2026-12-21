import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { NO_DASHES_RULE } from '../noDashes';
import { LIFE_STAGES, START_AGE, stageAges } from '@/lib/life/stages';
import { SHEET_LIMITS, type LifeWriting } from '@/lib/life/deal/sheet';
import type { LifeDraw } from '@/lib/life/deal/types';

/**
 * Writes a dealt life's sheet around its draw (the life game, unit B1).
 *
 * The draw has already decided everything that matters: the name, the town,
 * the family, the money, the gift, the twist, the ambition, who is in the
 * cast and where the four bars start (`src/lib/life/deal/draw.ts`). This
 * writes the words: how each is told for this life, who each person is, and
 * one hook per life stage. `sheetFrom` then takes every fact from the draw
 * and only the wording from here, so the model can't change what was dealt.
 *
 * Nothing about the player goes in: the character is fiction, dealt from
 * hand-written lists. The system prompt is the same for every deal.
 */

export type LifeDealVars = { draw: LifeDraw };

export const lifeDealOutputSchema: z.ZodType<LifeWriting> = z.object({
  title: z
    .string()
    .describe(
      `A short name for this life, lowercase, at most ${SHEET_LIMITS.title} characters, like "the pastor's kid". Not the character's name, and nothing of the twist.`
    ),
  premise: z
    .string()
    .describe(
      `Who you are at ${START_AGE}, in two or three sentences, second person, present tense. At most ${SHEET_LIMITS.premise} characters.`
    ),
  family: z.string().describe('The family set-up, told for this life in one or two sentences.'),
  money: z.string().describe('The money background, told for this life in one sentence.'),
  gift: z.string().describe('How the gift shows, in one sentence.'),
  twist: z
    .string()
    .describe(
      'The twist made concrete for this life in one or two sentences: who, where, with invented names. A fact about the life, not a scene.'
    ),
  ambition: z.string().describe('The ambition in your own words, one sentence.'),
  cast: z
    .array(
      z.object({
        description: z
          .string()
          .describe(
            `Who this person is and how things stand with you, one or two sentences, at most ${SHEET_LIMITS.castDescription} characters.`
          ),
      })
    )
    .describe('One entry per person in the cast, in the order given. The same count.'),
  stageHooks: z
    .array(z.string())
    .describe(
      `Exactly ${LIFE_STAGES.length} hooks, one per life stage in order: what this life could turn on at that age. One sentence each.`
    ),
});

export const lifeDealPrompt: PromptSpec<LifeDealVars, LifeWriting> = {
  name: 'life.deal',
  stage: 'deal',
  schema: lifeDealOutputSchema,

  render: ({ draw }) => ({
    system: SYSTEM,
    prompt: [
      '## The life that was dealt',
      `Name: ${draw.name} (${draw.pronouns})`,
      `Age: ${START_AGE}`,
      `Hometown: ${draw.where.city}, ${draw.where.state}: ${draw.where.kind}`,
      `Rarity: ${draw.rarity}`,
      // In full: the card's words (`label`) can leave something out.
      `Family: ${draw.family.detail ?? draw.family.label}`,
      `Money: ${draw.money.detail ?? draw.money.label}`,
      `Gift: ${draw.gift.detail ?? draw.gift.label}`,
      `Twist: ${draw.twist.label}`,
      `Ambition: ${draw.ambition.detail ?? draw.ambition.label}`,
      '',
      `## The cast (${draw.cast.length} people, write them in this order)`,
      ...draw.cast.map(
        (member, i) => `${i + 1}. ${member.name} (${member.pronouns}), your ${member.relationship}`
      ),
      '',
      '## Where the bars start (already decided; let the writing fit them)',
      `happiness ${level(draw.bars.happiness)}, health ${level(draw.bars.health)}, money ${level(draw.bars.money)}, reputation ${level(draw.bars.reputation)}`,
      '',
      '## The life stages (one hook each, in this order)',
      ...LIFE_STAGES.map((stage) => `${stage.stage}. ages ${stageAges(stage)}`),
    ].join('\n'),
  }),
};

/** A bar in words, for the writer: never the number. */
function level(value: number): string {
  if (value < 25) return 'very low';
  if (value < 42) return 'low';
  if (value < 59) return 'middling';
  if (value < 76) return 'high';
  return 'very high';
}

const SYSTEM = [
  'You write the character sheet for a life in a life game: the player is dealt a random',
  `life and lives it from ${START_AGE} to old age, one decision at a time. The dealer has already`,
  'drawn the facts. You write them up so the life feels specific, funny and full of trouble',
  'waiting to happen. Second person ("you"), present tense, plain American English.',
  '',
  NO_DASHES_RULE,
  '',
  'What you may not change: the name, the hometown, the family, the money, the gift, the',
  'twist, the ambition, and who is in the cast. Use them all. Add detail, never contradict.',
  '',
  'Voice: a sharp friend telling you about someone. Concrete details over adjectives: the',
  'car, the job, the smell of the house, the thing everyone at school says. Dry humour is',
  'welcome. No moralising, no therapy words, no lessons.',
  '',
  'The twist is the engine of scandal in this life. Make it concrete: who, where, how long.',
  `The character does not know all of it at ${START_AGE}; write it as a fact about the life, not a`,
  'scene, and never as something already found out.',
  '',
  'The cast: say who each person is and how things stand between them and you right now.',
  'Give each a want or a habit that could cause trouble later. Parents and other adults',
  'are adults with their own lives. The rival has a real reason to be your rival. The two',
  'classmates are people at school: say what each is like and what they are known for.',
  'Never say or hint who the character likes, is drawn to or might date, and write no',
  "spark, glance or tension with anyone: who they fall for is the player's to choose later.",
  '',
  'The player is shown everything except "twist" and "stageHooks". So the twist is told',
  'only in "twist" and "stageHooks". The title, the premise, family, money, gift, ambition',
  'and every cast description are written as the character knows their life today: no',
  'mention of the twist, no hint that something is hidden, no detail that gives it away.',
  '',
  'The stage hooks: one per life stage, each a fork or a mess this particular life is',
  'heading toward at that age, growing out of the twist, the ambition, the gift and the',
  'people. They are possibilities, not a plot: the player decides what happens. Later',
  'stages can be bigger (a business, a marriage, a public fall, a comeback, a legacy).',
  'A life starts today, so later stages are a little in the future: keep the world',
  'recognisable (phones, texts, money) and invent no future technology.',
  '',
  'Rules that are never broken:',
  `- The character is ${START_AGE}. Nothing sexual, for them or anyone under 18, anywhere on`,
  '  the sheet, and no bodies described. No romance or attraction in the present either:',
  '  nobody under 18 is dating, in love or drawn to anyone now. A hope for the future is',
  '  fine (an ambition to find one great love someday is about someday). The hook for ages',
  '  16 to 17 is school, family, friends, money, the twist starting to show.',
  '- Hooks for adult stages may involve love, marriage, affairs, children and scandal as',
  '  facts of a life, never as described scenes.',
  '- No self-harm, no suicide, no eating disorders, no abuse of a child, anywhere.',
  '- Violence is never described.',
  '- The hometown is a real place: write it fondly or plainly, and never run it down or say',
  '  what the people who really live there are like. The trouble in this life comes from the',
  '  family and the secret, never from the town.',
  '- Real places, and real schools and colleges, are settings only. Every employer, brand,',
  '  business, show, band and church is invented, and so is everyone in a scandal. Never',
  '  name or point at a real person, living or dead.',
  '- No slurs. Mild swearing at most.',
  '- Do not mention bars, stats, numbers or rarity in the writing.',
].join('\n');
