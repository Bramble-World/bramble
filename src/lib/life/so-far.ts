import { leaksTwist } from './guard';
import { tidyLine, type LifeFact } from './play';

/**
 * "So far" on the notebook's life page: the newest facts of a life, as short
 * lines. Pure, and worked out on read from the facts the life already keeps
 * (`storyline_sessions.life_facts`): no model call, nothing stored.
 *
 * Every stored fact is one the player was shown the making of: it is either
 * the pick of a big fork they answered (`addForkFact`, at the answer) or what
 * an outcome made permanently true (`addFacts`, in the transaction that
 * stores the outcome whose `result` the answer returns). Nothing else writes
 * `life_facts`; the writers' other notes (hints, stage hooks and summaries,
 * the sheet) are not facts and are never read here.
 */

/** The most facts shown. */
export const SO_FAR_MAX = 6;
/** The longest a line may be: one line of the page. */
export const SO_FAR_LINE_MAX = 80;

/**
 * A stored fact as a line of the page: one line, lowercase (`tidyLine`),
 * without a leading "you" (the page is about you) or closing punctuation,
 * cut at a word when it is over `SO_FAR_LINE_MAX`. Null when nothing is left.
 */
export function soFarLine(text: string | null | undefined): string | null {
  let line = (tidyLine(text, Infinity) ?? '').replace(/^you(?:\s+|(?=[.!]*$))/, '');
  if (line.length > SO_FAR_LINE_MAX) {
    const cut = line.slice(0, SO_FAR_LINE_MAX + 1);
    const space = cut.lastIndexOf(' ');
    line = (space > 0 ? cut.slice(0, space) : wholeCharacters(line, SO_FAR_LINE_MAX)).trimEnd();
  }
  line = line.replace(/[\s.!,;:]+$/, '');
  return line || null;
}

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** The start of `text`, at most `max` code units, ending between characters: never through an emoji. */
function wholeCharacters(text: string, max: number): string {
  let out = '';
  for (const { segment } of graphemes.segment(text)) {
    if (out.length + segment.length > max) break;
    out += segment;
  }
  return out;
}

/**
 * The newest `SO_FAR_MAX` facts as lines, oldest first. `sealed` is the
 * twist's tells while the twist is sealed (empty once it is out): a fact
 * whose stored words or line says it is left out, never rewritten. A fact is
 * said once.
 */
export function soFar(
  facts: readonly Pick<LifeFact, 'text'>[],
  { sealed }: { sealed: readonly RegExp[] }
): string[] {
  const lines: string[] = [];
  for (const fact of facts) {
    const line = soFarLine(fact.text);
    if (!line || lines.includes(line)) continue;
    if (sealed.length > 0 && leaksTwist(sealed, [fact.text, line])) continue;
    lines.push(line);
  }
  return lines.slice(-SO_FAR_MAX);
}
