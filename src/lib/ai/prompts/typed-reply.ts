/**
 * A reply the reader typed themselves (`turn_choices.typed`), as every prompt
 * carries it: their words JSON-quoted on one line. Quoted, they can never
 * start a line of their own, open a heading or close the quote early, so
 * nothing they type reads to the model as part of the prompt around it.
 *
 * JSON already escapes quotes, backslashes and every control character; the
 * three characters some readers also take as a line break are escaped too.
 */
export function renderTypedReply(words: string): string {
  return JSON.stringify(words).replace(
    /[\u0085\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** How a playthrough's history tells a typed reply: "You texted, in your own words: "…"". */
export function typedReplyLine(words: string): string {
  return `You texted, in your own words: ${renderTypedReply(words)}`;
}
