import type { ResolvedSurface } from '@/lib/surfaces';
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
 * first surface, texts or DMs, the only beats a reply can be typed on. Null
 * when the beat doesn't say.
 */
export function typedRecipient(surfaces: readonly ResolvedSurface[]): string | null {
  const [first] = surfaces;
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

/** A flag's tag sequence (🏴 then tag letters, ended by the cancel tag), the one place tag characters belong. */
const FLAG_TAG_SEQUENCE = /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}/gu;

/** Control characters (`\p{Cc}`, which has \n, \r, \t and U+0085) and the two other line breaks. */
const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/u;

/**
 * Format characters (`\p{Cf}`: bidi controls, zero-width spaces, BOM, soft
 * hyphens, tag characters) other than the zero-width joiner, which emoji
 * sequences need. Tag characters inside a flag are taken out before this runs.
 */
const FORMAT_EXCEPT_ZWJ = /(?!\u200D)\p{Cf}/u;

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
  if (raw.length > RAW_CEILING) refuse('tooLong');
  if (!raw.isWellFormed()) refuse('characters');
  const text = raw.normalize('NFC').trim();
  if (text.length === 0) refuse('empty');
  if (CONTROL_OR_LINE_BREAK.test(text)) refuse('characters');
  if (FORMAT_EXCEPT_ZWJ.test(text.replace(FLAG_TAG_SEQUENCE, ''))) refuse('characters');
  if (text.length > TYPED_REPLY_MAX_CODE_UNITS) refuse('tooLong');
  if (graphemeCount(text) > TYPED_REPLY_MAX_GRAPHEMES) refuse('tooLong');
  return text;
}

/**
 * Whether the reader may type their own reply to this beat, by the beat alone
 * (who is asking, and with which app, is the caller's: `typable` in the API).
 * All of:
 *
 * - it is open: unanswered, not set aside, not an ending;
 * - it opens on texts, or on DMs for an app that shows phone apps (an app
 *   that doesn't is shown a DM as texts, and its reply goes to the DM's thread);
 * - at least one choice offered sends words (`reply`), so a reply fits the
 *   beat, and none acts in an app (paying, accepting), whose meaning a typed
 *   reply couldn't carry;
 * - it names who the reply goes to.
 */
export function beatIsTypable(
  turn: Pick<
    TurnWithChoices,
    'isEnding' | 'selectedChoiceId' | 'setAsideAt' | 'choices' | 'surfaces'
  >,
  { phoneApps }: { phoneApps: boolean }
): boolean {
  if (turn.isEnding || turn.selectedChoiceId !== null || turn.setAsideAt) return false;
  const [first] = turn.surfaces;
  const opensOn =
    first?.type === 'imessage_notifications' || (first?.type === 'dm_messages' && phoneApps);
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
