/**
 * No dashes in what the reader sees.
 *
 * Em dashes read as an instant AI giveaway, and the story is meant to feel
 * like a real group chat (`VOICE` in turn.prompt.ts). The prompts ask for
 * none, and carry none themselves for the model to mirror, but a model still
 * writes them now and then. This is the guarantee: every generated output
 * passes through `withoutDashes` where it is parsed (both generators), before
 * anything reads or saves it.
 *
 * What it rewrites, in prose:
 * - an em dash (—, and the horizontal bar and two- and three-em dashes), an en
 *   dash with a space on each side, and a double hyphen standing alone;
 * - between clauses, or unspaced between words: ", ";
 * - a pair around an aside: a comma each side, which is the same rule twice;
 * - at the end of the text, of a line, or before a closing quote or bracket:
 *   "..." (nothing after a full stop, a comma and the like);
 * - before a full stop, "?" or "!": "..." with the mark kept, one ellipsis;
 * - before a comma, colon or semicolon, after an opening quote, or at the
 *   start of the text or a line: dropped;
 * - after a full stop, "?" or "!": dropped, and in text written in sentence
 *   case the next word starts with a capital.
 * Then the commas and spaces it may have doubled are tidied (", ," and ",."
 * and the like). Ranges keep their en dash, and an em dash between numbers
 * becomes one: "3–4", "1998—2001" (now "1998–2001"), "9 pm – late".
 * Text with no dash is returned untouched.
 */
export function noDashes(text: string): string {
  if (!MAY_HAVE_DASH.test(text)) return text;

  // Ranges first, parked under a placeholder so nothing below touches them.
  let out = text.replace(RANGE, (_match, left: string, before: string, after: string) => {
    return `${left}${before}${RANGE_MARK}${after}`;
  });

  out = out
    // The other long dashes are em dashes.
    .replace(/[\u2015\u2E3A\u2E3B]/g, EM)
    // A spaced en dash, or one opening or closing a line, is a dash in prose.
    .replace(/(^|[ \t])\u2013(?=[ \t]|$)/gm, `$1${EM}`)
    // So is a double hyphen standing alone, or ending a word at a line's end.
    .replace(/(^|[ \t])--(?=[ \t]|$)/gm, `$1${EM}`)
    .replace(/(?<=[^\s-])--$/gm, EM);

  if (out.includes(EM)) {
    out = out.replace(DASH_RUN, (match: string, offset: number, whole: string) =>
      replacement(whole.slice(0, offset), whole.slice(offset + match.length), sentenceCase(text))
    );
    out = tidy(out);
  }
  return out.replaceAll(RANGE_MARK, EN);
}

/**
 * `value` with `noDashes` applied to every string in it, at any depth, except
 * under the keys in `KEPT`: ids, names and labels the server reads back or
 * matches on, and time labels, which are printed as written. Returns a new
 * value; the input is not changed. Used on every generated output and every
 * partial one, so a streamed draft says what the saved beat says.
 */
export function withoutDashes<T>(value: T): T {
  return walk(value, null) as T;
}

/**
 * Keys whose strings are left exactly as the model wrote them.
 *
 * - Ids and codes: the server resolves them (`*Id`, `*Ids`, `*Code`).
 * - Names: matched against each other within one output (`betweenNames`,
 *   `participantNames` and `aboutName` name someone from `name`), and against
 *   the transcript (`sourceHandle`).
 * - Time labels, printed as written and where an en dash is a range: the lock
 *   screen's clock and date (`clockTime`, `dateLabel`), an email's
 *   (`emailTimeLabel`), a boarding pass's (`tripDateLabel`, `tripBoardsLabel`),
 *   a ticket's event in tab (`bankWhen`: "fri, 9 pm – late"), and a plan's
 *   start in 24-hour time (`inviteTime`, a plan's `time`).
 */
const KEPT_KEYS = new Set([
  'name',
  'sourceHandle',
  'clockTime',
  'dateLabel',
  'emailTimeLabel',
  'tripDateLabel',
  'tripBoardsLabel',
  'bankWhen',
  'inviteTime',
  'time',
]);
const KEPT_SUFFIX = /(?:Id|Ids|Code|Name|Names)$/;

export function keepsDashes(key: string): boolean {
  return KEPT_KEYS.has(key) || KEPT_SUFFIX.test(key);
}

function walk(value: unknown, key: string | null): unknown {
  if (typeof value === 'string') return key !== null && keepsDashes(key) ? value : noDashes(value);
  if (Array.isArray(value)) return value.map((item) => walk(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, walk(v, k)])
    );
  }
  return value;
}

const EM = '\u2014';
const EN = '\u2013';
/** Stands in for a range's en dash while the rest is rewritten. */
const RANGE_MARK = '\u0001';
/** Marks where the next letter should be a capital. */
const CAPITAL = '\u0002';

const MAY_HAVE_DASH = /[\u2013\u2014\u2015\u2E3A\u2E3B]|--/;

/**
 * A number, or a time ("9 pm", "9:30am"), then an en or em dash, then a
 * number or the open end of a time range ("late", "midnight"). At most one
 * space each side, kept as written.
 */
const RANGE =
  /(\d(?:\s?(?:am|pm|a\.m\.|p\.m\.))?)([ \t]?)[\u2013\u2014\u2015]([ \t]?)(?=\d|(?:late|midnight|noon|close)\b)/gi;

/** One dash, or several in a row, and the spaces around them. */
const DASH_RUN = /[ \t]*\u2014(?:[ \t]*\u2014)*[ \t]*/g;

const OPENERS = new Set(['"', '\u201C', '\u2018', "'", '(', '[', '\u00AB']);
const CLOSERS = new Set(['\u201D', '\u2019', ')', ']', '\u00BB']);

function replacement(before: string, after: string, capitals: boolean): string {
  const prev = before.at(-1) ?? '';
  const next = after[0] ?? '';

  const startsText =
    prev === '' || prev === '\n' || (OPENERS.has(prev) && /(^|\s)$/.test(before.slice(0, -1)));
  const endsText =
    next === '' ||
    next === '\n' ||
    CLOSERS.has(next) ||
    // A straight quote right after the dash closes a quote; after a space it opens one.
    ((next === '"' || next === "'") && !/^["'][A-Za-z0-9]/.test(after));

  if (startsText) return '';
  if (endsText) return /[.!?\u2026,;:]$/.test(before) ? '' : '...';
  if (next === '.' || next === '?' || next === '!') {
    return /[.!?\u2026]$/.test(before) ? '' : '...';
  }
  if (next === ',' || next === ';' || next === ':') return '';
  // An ellipsis trails off; it doesn't end the sentence.
  if (/(?:\.\.|[,;:\u2026])$/.test(before)) return ' ';
  if (/[.!?]$/.test(before)) return capitals ? ` ${CAPITAL}` : ' ';
  return ', ';
}

/** Whether the text is written in sentence case: its first letter a capital. */
function sentenceCase(text: string): boolean {
  const first = text.match(/\p{L}/u)?.[0];
  return first !== undefined && first !== first.toLowerCase();
}

function tidy(text: string): string {
  return (
    text
      .replace(new RegExp(`${CAPITAL}(\\p{Ll})`, 'gu'), (_m, letter: string) =>
        letter.toUpperCase()
      )
      .replaceAll(CAPITAL, '')
      // ", ," and ",." and the like: the stronger mark wins.
      .replace(/,(?:[ \t]*,)+/g, ',')
      .replace(/,[ \t]*(?=[.!?\u2026])/g, '')
      .replace(/\.{4,}/g, '...')
      // Spaces doubled inside a line, and any left at a line's end.
      .replace(/(\S)[ \t]{2,}/g, '$1 ')
      .replace(/[ \t]+$/gm, '')
  );
}

/**
 * The rule in every system prompt whose output the reader sees (`VOICE` in
 * turn.prompt.ts, and the ending, card, pool, personal, duet, recast,
 * consequence and backfill writers). `noDashes` is the guarantee; this keeps
 * the model from leaning on what it would take out.
 */
export const NO_DASHES_RULE =
  "Never use em dashes or en dashes in anything the reader sees; real people texting don't. Use a comma, a full stop, '...', or a new text.";
