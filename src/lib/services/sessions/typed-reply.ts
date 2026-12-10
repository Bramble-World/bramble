import type { ResolvedSurface } from '@/lib/surfaces';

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
