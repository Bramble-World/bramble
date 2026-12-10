/**
 * The crossing quote guard (invariants.md §3: nothing typed ever crosses).
 * A beat queued for the other side of a story for two is the model's
 * retelling, never the reader's words; but a reply the reader typed is in
 * the consequence prompt, and a model can echo it. A beat that shares a run
 * of `QUOTE_RUN` words with it, once both are normalised, stays on this side.
 * Pure.
 */

/** This many words in a row, the same in both, is a quote. */
export const QUOTE_RUN = 5;

/** Lowercase words, without accents, punctuation or apostrophes ("Don't!" is "dont"). */
export function normalisedWords(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function runs(words: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + QUOTE_RUN <= words.length; i += 1) {
    out.add(words.slice(i, i + QUOTE_RUN).join(' '));
  }
  return out;
}

/** Whether `text` repeats `QUOTE_RUN` or more of `typed`'s words in a row. */
export function quotesTyped(text: string, typed: string): boolean {
  const theirs = runs(normalisedWords(typed));
  if (!theirs.size) return false;
  for (const run of runs(normalisedWords(text))) {
    if (theirs.has(run)) return true;
  }
  return false;
}
