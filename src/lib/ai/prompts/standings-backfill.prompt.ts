import { z } from 'zod';
import { PromptSpec } from '../prompt';
import type { SessionContext } from '@/lib/services/generation/generation.types';
import { describeStanding, type Standing } from '@/lib/life/standing';
import { shortId } from './short-ids';
import { NO_DASHES_RULE } from '../noDashes';
import { TYPED_WORDS_RULES, typedReplyLine } from './typed-reply';

/**
 * The standings backfill: where the people in one of a player's ChatGPT
 * stories stand with them, from what has already happened in it.
 *
 * Life state is recorded one decision at a time by the consequence step, from
 * when it covers a player. The choices made before that left nothing, so the
 * people in the story the player is in the middle of would start from a blank
 * baseline. This reads the playthrough once, up to the cutoff, and returns
 * what the consequence step would have recorded by now, in one answer. What it
 * returns is clamped and filtered in code (`standings.backfill.ts`) like the
 * consequence step's.
 */

export type BackfillCastMember = {
  characterId: string;
  name: string;
  /** What they are to the reader: a relationship label, or its meaning. Null if the story never says. */
  toYou: string | null;
};

export type BackfillPerson = BackfillCastMember & {
  /**
   * Where they start, shown in words (`describeStanding`), never numbers: their
   * baseline, or where an earlier story of the player's left them.
   */
  standing: Standing;
  /** What an earlier story left: how they feel, what they remember, what they know. */
  line: string | null;
  memory: string | null;
  facts: string[];
};

export type StandingsBackfillVars = {
  title: string;
  tone: string | null;
  /** Everyone the reader has met in the story, but the reader. */
  cast: BackfillCastMember[];
  /** Of the cast, the people to record: nobody has recorded how they see the reader yet. */
  people: BackfillPerson[];
  /** The playthrough, up to the first choice not settled before the cutoff. */
  session: SessionContext;
};

/**
 * Steps are plain integers with no bounds in the schema, as in the consequence
 * step: an overshoot is clamped in code (`backfillStepLimit`) rather than
 * failing the whole answer.
 */
export const standingsBackfillOutputSchema = z.object({
  people: z
    .array(
      z.object({
        characterId: z.string().describe('A character id from "## Record".'),
        closeness: z
          .number()
          .int()
          .nullable()
          .describe(
            'How much closer (+) or further apart (-) the story so far has brought them, in all. Null if unchanged.'
          ),
        trust: z
          .number()
          .int()
          .nullable()
          .describe(
            'How much more (+) or less (-) they trust the reader after the story so far. Null if unchanged.'
          ),
        tension: z
          .number()
          .int()
          .nullable()
          .describe(
            'How much more (+) or less (-) friction there is after the story so far. Null if unchanged.'
          ),
        line: z
          .string()
          .nullable()
          .describe(
            'How they feel about the reader now, under 10 words, lowercase, as a friend would describe them: "warming to you again", "still a bit hurt about the party". A feeling, not what they know, never in their own voice. Null if the story has not reached them.'
          ),
        memory: z
          .string()
          .nullable()
          .describe(
            'The one thing they will remember the reader for, under 15 words: "you covered for her with her mom". Null unless the story so far gave them one.'
          ),
        facts: z
          .array(z.string())
          .describe(
            'At most two things they know about the reader that would matter if they came up later, lowercase, starting with "you": "you read her texts while she slept". Empty if nothing like that.'
          ),
      })
    )
    .describe(
      'Each person under "## Record" whom the story so far has reached, once. Empty if nobody.'
    ),
});

export type StandingsBackfillOutput = z.infer<typeof standingsBackfillOutputSchema>;

export const standingsBackfillPrompt: PromptSpec<StandingsBackfillVars, StandingsBackfillOutput> = {
  name: 'standings.backfill',
  stage: 'consequence',
  schema: standingsBackfillOutputSchema,

  render: ({ title, tone, cast, people, session }) => ({
    system: [
      "The reader's stories are episodes of one ongoing life, and the people in them",
      'remember the reader from one story to the next. Nothing has recorded yet how',
      'this story moved the people under "## Record". Read the playthrough so far and',
      'record where each of them stands with the reader now, after everything the',
      'reader has chosen in it:',
      '- Each starts where "## Record" says: from what they are to the reader, or from',
      '  where an earlier story left them (now, remembers, knows). Give how far this',
      '  story so far has moved them from there, on each scale.',
      '- Only choices that really reached someone move them: they saw it, heard it,',
      '  were part of it, or were talked about in a way they will find out.',
      '- Count each choice that reached them as it happened: an ordinary choice aimed',
      '  at them (warm, cold, honest, evasive) is 3-5; something they will remember is',
      '  6-8; 10 is a betrayal, a rescue or a confession. Add them up.',
      '- Closeness, trust and tension move separately: covering for a friend can bring',
      '  you closer and still cost trust if they find out you lied to do it.',
      '- Leave out anyone the story has not really reached yet.',
      '- The line is how they feel about the reader, as a friend would put it:',
      '  "warming to you again", "relieved you finally said it", "quietly keeping',
      '  score". Not what they know, not their own words to the reader.',
      '- A fact is something they know about the reader that would carry weight if it',
      '  came up later: a secret, a promise, an admission, a lie they caught, what the',
      '  reader wants from them. Never errands or logistics. At most two each.',
      '- Never restate what they already know (under "knows") in other words. Give a',
      '  line or memory only if this story changed it.',
      "- Write the line and the memory in the story's own plain words, never numbers.",
      '- They are read back to the writer of every later beat. So they hold only what',
      '  the playthrough below shows, and name only people under "## Cast". Never',
      '  invent what the story has not established.',
      '- Only reference character ids that appear under "## Record", each once.',
      `- ${NO_DASHES_RULE}`,
    ].join('\n'),
    prompt: [
      `# ${title}`,
      tone ? `Register: ${tone}` : null,
      '',
      '## Cast',
      ...cast.map(
        (person) =>
          `- ${shortId(person.characterId)} (${person.name})${person.toYou ? `: ${person.toYou}` : ''}`
      ),
      '',
      '## The playthrough',
      ...session.turns.map((turn, i) =>
        [
          `### Beat ${i + 1}`,
          `${turn.headline ? `${turn.headline} ` : ''}${turn.narrativeContent}`,
          ...turn.surfaceLines,
          // A reply the reader typed is their words, quoted (typed-reply.ts).
          ...(turn.selectedChoiceTyped && turn.selectedChoiceReply
            ? [typedReplyLine(turn.selectedChoiceReply)]
            : [
                ...(turn.selectedChoiceLabel ? [`You chose: ${turn.selectedChoiceLabel}`] : []),
                ...(turn.selectedChoiceReply ? [`You sent: "${turn.selectedChoiceReply}"`] : []),
              ]),
        ].join('\n')
      ),
      '',
      '## Record',
      ...people.map((person) =>
        [
          `- ${shortId(person.characterId)} (${person.name}): starts at ${describeStanding(person.standing)}`,
          ...(person.line ? [`  now: ${person.line}`] : []),
          ...(person.memory ? [`  remembers: ${person.memory}`] : []),
          ...(person.facts.length ? [`  knows: ${person.facts.join('; ')}`] : []),
        ].join('\n')
      ),
      // Only with a reply typed in the reader's own words, so every other
      // backfill's prompt is unchanged.
      ...(session.turns.some((turn) => turn.selectedChoiceTyped) ? TYPED_WORDS_RULES : []),
      '',
      'Record where they stand now.',
    ]
      .filter((line) => line !== null)
      .join('\n'),
  }),
};
