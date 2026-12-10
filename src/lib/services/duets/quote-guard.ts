/**
 * The crossing quote guard (invariants.md §3: nothing typed ever crosses).
 * A beat queued for the other side of a story for two is the model's
 * retelling, never the reader's words; but a reply the reader typed is in
 * the prompts, and a model can echo it. A beat that shares a run of
 * `QUOTE_RUN` words with any reply they typed in the story, once both are
 * normalised, stays on this side. A reply of 3 or 4 words is a run of its
 * own, whole; one under 3 words is too common to tell from ordinary words,
 * and only the prompt rules keep it. Pure.
 */

/** This many words in a row, the same in both, is a quote. */
export const QUOTE_RUN = 5;

/** A reply this short or shorter is never matched: "ok see you" is everyone's. */
export const SHORTEST_QUOTE = 3;

/** Every apostrophe-like mark, removed so "don't", "donʼt" and "don’t" read alike. */
const APOSTROPHES =
  /['`\u00B4\u02B9\u02BB\u02BC\u02BD\u02C8\u2018\u2019\u201B\u2032\u2035\uFF07]/gu;

/** Lowercase words, without accents, punctuation or apostrophes ("Don't!" is "dont"). */
export function normalisedWords(text: string): string[] {
  // Before and after decomposing: some (´) decompose into a space and a mark.
  return text
    .replace(APOSTROPHES, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(APOSTROPHES, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function runs(words: string[], length: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + length <= words.length; i += 1) {
    out.add(words.slice(i, i + length).join(' '));
  }
  return out;
}

/** Whether `text` repeats a run of any of `typed`, the replies the reader typed. */
export function quotesTyped(text: string, typed: readonly string[]): boolean {
  const said = normalisedWords(text);
  return typed.some((reply) => {
    const words = normalisedWords(reply);
    if (words.length < SHORTEST_QUOTE) return false;
    const length = Math.min(QUOTE_RUN, words.length);
    const theirs = runs(words, length);
    for (const run of runs(said, length)) {
      if (theirs.has(run)) return true;
    }
    return false;
  });
}
