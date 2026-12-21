import type { ResolvedSurface } from '@/lib/surfaces';
import { SUBDIVISION_FLAG } from '@/lib/ai/prompts/typed-reply';
import { ValidationError } from '@/lib/utils/errors';
import type { TurnWithChoices } from './sessions.types';

/**
 * Typed replies (`turn_choices.typed`): the reader's own words, stored as a
 * choice of their own so everything that keys off `selected_choice_id` reads
 * them like any answer. Never one of the choices offered.
 */

/** The label a typed reply is stored with. Never shown as an option. */
export const TYPED_REPLY_LABEL = 'Your own reply';

/**
 * The choices a turn offered, without the reader's own reply: what every
 * reader that lists, counts or reads back the options uses.
 */
export function offered<C extends { typed?: boolean }>(choices: readonly C[]): C[] {
  return choices.filter((choice) => !choice.typed);
}

/**
 * Who a typed reply went to: the sender of the newest message on the beat's
 * first surface, texts or DMs, or the group's name on a life's group chat
 * (the reply is the reader's message to the whole group). Null when the beat
 * doesn't say.
 */
export function typedRecipient(surfaces: readonly ResolvedSurface[]): string | null {
  const [first] = surfaces;
  if (first?.type === 'group_messages') return first.group.name || null;
  if (first?.type === 'imessage_notifications') return first.notifications[0]?.sender.name ?? null;
  if (first?.type === 'dm_messages') return first.sender.name;
  return null;
}

/** The most a typed reply may be, in graphemes (what a person counts as characters). */
export const TYPED_REPLY_MAX_GRAPHEMES = 280;

/**
 * The most a typed reply may be in UTF-16 code units, after normalising. 280
 * graphemes of plain text is 280; emoji with skin tones and family sequences
 * take more, and about 1,200 lets 280 of nearly anything through while
 * keeping a reply to a bounded size.
 */
export const TYPED_REPLY_MAX_CODE_UNITS = 1200;

/**
 * Past this many code units, before normalising, a reply is refused without
 * being looked at any further: nothing that long can normalise to a reply.
 */
const RAW_CEILING = TYPED_REPLY_MAX_CODE_UNITS * 4;

/** Control characters (`\p{Cc}`, which has \n, \r, \t and U+0085) and the two other line breaks. */
const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/u;

/**
 * Format characters (`\p{Cf}`: bidi controls, zero-width spaces, BOM, soft
 * hyphens, tag characters) other than the zero-width joiner (emoji sequences)
 * and non-joiner (Persian, Hindi and other scripts). The tags of the three
 * subdivision flags (`SUBDIVISION_FLAG`: England, Scotland, Wales) are taken
 * out before this runs; any other tag character, after a 🏴 or not, is refused.
 */
const FORMAT_EXCEPT_JOINERS = /(?![\u200C\u200D])\p{Cf}/u;

/** Variation selectors: at most one belongs to a character (an emoji's U+FE0F). */
const VARIATION_SELECTOR = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;

/** Combining marks other than variation selectors. */
const COMBINING_MARK = /(?![\uFE00-\uFE0F\u{E0100}-\u{E01EF}])\p{M}/gu;

/**
 * Per grapheme, at most one variation selector and four combining marks:
 * enough for any real script (a Devanagari or Thai cluster) or emoji (a keycap
 * is one of each); past it, marks stack into "zalgo" or carry text no one sees.
 */
export const MAX_SELECTORS_PER_GRAPHEME = 1;
export const MAX_MARKS_PER_GRAPHEME = 4;

/**
 * Letters and symbols to Unicode that draw nothing: the Hangul fillers and the
 * blank braille pattern. Never counted as something to send.
 */
const BLANK_LOOKALIKES = /[\u115F\u1160\u3164\uFFA0\u2800]/gu;

/** Something a person can see: a letter, number, punctuation mark or symbol. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** How many graphemes a string is: what a person would count as characters. */
export function graphemeCount(text: string): number {
  return [...graphemes.segment(text)].length;
}

/**
 * Why a typed reply is refused, as a fixed phrase for `fields.text`. Never
 * the reply itself, nor any part of it: this goes into the error the app sees,
 * and an error can reach the logs.
 */
export const TYPED_REPLY_INVALID = {
  empty: 'write something to send',
  tooLong: `must be at most ${TYPED_REPLY_MAX_GRAPHEMES} characters`,
  tooLarge: 'too long to send',
  characters: 'must be one line, without control or invisible characters',
} as const;

/**
 * A reply as it is checked, sent and stored: NFC, trimmed, one line, 1–280
 * graphemes. Throws `ValidationError` on `fields.text` otherwise, with a
 * message that never quotes what was typed.
 */
export function normaliseTypedReply(raw: string): string {
  const refuse = (why: keyof typeof TYPED_REPLY_INVALID): never => {
    throw new ValidationError('That reply cannot be sent', { text: TYPED_REPLY_INVALID[why] });
  };
  if (raw.length > RAW_CEILING) refuse('tooLarge');
  if (!raw.isWellFormed()) refuse('characters');
  const text = raw.normalize('NFC').trim();
  if (text.length === 0) refuse('empty');
  if (CONTROL_OR_LINE_BREAK.test(text)) refuse('characters');
  if (FORMAT_EXCEPT_JOINERS.test(text.replace(SUBDIVISION_FLAG, ''))) refuse('characters');
  if (!VISIBLE.test(text.replace(BLANK_LOOKALIKES, ''))) refuse('empty');
  if (text.length > TYPED_REPLY_MAX_CODE_UNITS) refuse('tooLarge');
  let count = 0;
  for (const { segment } of graphemes.segment(text)) {
    count++;
    const selectors = segment.match(VARIATION_SELECTOR)?.length ?? 0;
    const marks = segment.match(COMBINING_MARK)?.length ?? 0;
    if (selectors > MAX_SELECTORS_PER_GRAPHEME || marks > MAX_MARKS_PER_GRAPHEME) {
      refuse('characters');
    }
  }
  if (count > TYPED_REPLY_MAX_GRAPHEMES) refuse('tooLong');
  return text;
}

/**
 * Whether the reader may type their own reply to this beat, by the beat alone
 * (who is asking, and with which app, is the caller's: `typable` in the API).
 * All of:
 *
 * - it is open: unanswered, not set aside, not an ending;
 * - it opens on texts, or on DMs for an app that shows phone apps (an app
 *   that doesn't is shown a DM as texts, and its reply goes to the DM's thread),
 *   or on a life's group chat for an app that plays lives (`groups`: the
 *   reply is the reader's message to the group);
 * - at least one choice offered sends words (`reply`), so a reply fits the
 *   beat, and none acts in an app (paying, accepting), whose meaning a typed
 *   reply couldn't carry;
 * - it names who the reply goes to.
 */
export function beatIsTypable(
  turn: Pick<
    TurnWithChoices,
    'isEnding' | 'selectedChoiceId' | 'setAsideAt' | 'choices' | 'surfaces'
  > &
    Pick<Partial<TurnWithChoices>, 'lifeKind'>,
  { phoneApps, groups = false }: { phoneApps: boolean; groups?: boolean }
): boolean {
  if (turn.isEnding || turn.selectedChoiceId !== null || turn.setAsideAt) return false;
  // A big fork in a life (the life game) is answered by one of its named
  // options: the pick becomes a permanent fact, which a typed reply has none of.
  if (turn.lifeKind === 'fork') return false;
  const [first] = turn.surfaces;
  const opensOn =
    first?.type === 'imessage_notifications' ||
    (first?.type === 'dm_messages' && phoneApps) ||
    (first?.type === 'group_messages' && groups);
  if (!opensOn) return false;
  const choices = offered(turn.choices);
  if (!choices.some((choice) => choice.reply !== null)) return false;
  if (choices.some((choice) => choice.act !== null && choice.act !== undefined)) return false;
  return typedRecipient(turn.surfaces) !== null;
}

/** A typed reply's length for analytics: a bucket, never the length itself, never the words. */
export type TypedLengthBucket = '1_20' | '21_80' | '81_160' | '161_280';

export function typedLengthBucket(text: string): TypedLengthBucket {
  const n = graphemeCount(text);
  if (n <= 20) return '1_20';
  if (n <= 80) return '21_80';
  if (n <= 160) return '81_160';
  return '161_280';
}

/** What a typed reply was typed on, for analytics: texts, DMs, a life's group chat, anything else, or nothing. */
export type TypedReplySurface =
  | 'imessage_notifications'
  | 'dm_messages'
  | 'group_messages'
  | 'other'
  | 'none';

export function typedReplySurface(surfaces: readonly ResolvedSurface[]): TypedReplySurface {
  const type = surfaces[0]?.type;
  if (type === undefined) return 'none';
  return type === 'imessage_notifications' || type === 'dm_messages' || type === 'group_messages'
    ? type
    : 'other';
}
