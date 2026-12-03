import { shortId } from './short-ids';
import { describeStanding, type Standing } from '@/lib/life/standing';

/**
 * How the people in a story see the reader, as a prompt is shown them.
 *
 * Shared by the consequence step (which records how a choice moved them) and
 * the beat writer (which plays them that way), so both read the same words.
 * Never the hidden numbers: a model shown 72 anchors on it.
 */

/** One person as a prompt is shown them. */
export type PromptStanding = {
  characterId: string;
  name: string;
  standing: Standing;
  line: string | null;
  memory: string | null;
  facts: string[];
};

/** The "How they see the reader" section: each person in words, never numbers. */
export function renderStandings(standings: PromptStanding[]): string[] {
  return [
    '## How they see the reader',
    ...standings.map((person) =>
      [
        `- ${shortId(person.characterId)} — ${person.name}: ${describeStanding(person.standing)}`,
        ...(person.line ? [`  now: ${person.line}`] : []),
        ...(person.memory ? [`  remembers: ${person.memory}`] : []),
        ...(person.facts.length ? [`  knows: ${person.facts.join('; ')}`] : []),
      ].join('\n')
    ),
    '',
  ];
}
