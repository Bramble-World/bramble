import type { ResolvedImessageNotifications } from '@/lib/surfaces';
import { dmThreads, type DmBeat, type DmThread } from './dms';

/**
 * The texts app's history, assembled from the beats the player has played,
 * across every story. Pure: `texts.service.ts` reads, this decides what is
 * shown. The same rules as the DM app's (`dms.ts`), which this builds on:
 *
 * - A beat of texts can carry texts from more than one person: each sender's
 *   texts on it go in that person's thread.
 * - The reply the player sent from the beat goes in the thread of whoever sent
 *   its newest text, as the phone shows it (the app's `TextThread`).
 * - Unread while their newest beat is waiting for an answer, never on an
 *   ending; a text naming someone the player hasn't met in that story is left
 *   out; never a thread with the player themselves.
 *
 * Nothing is stored: the turns and their `imessage_notifications` surfaces
 * are the only copy, so deleting a story (or the account) deletes its texts.
 */

/** One beat of texts as read: the surface, the beat it was on, and what was picked. */
export type TextBeat = Omit<DmBeat, 'surface'> & { surface: ResolvedImessageNotifications };

export type TextThread = DmThread;

/** Every thread, newest first by its last message. */
export function textThreads(
  beats: readonly TextBeat[],
  unmetIn: ReadonlyMap<string, readonly string[]>
): TextThread[] {
  return dmThreads(beats.flatMap(bySender), unmetIn);
}

/** A beat of texts as one beat per sender, each with only their texts on it. */
function bySender(beat: TextBeat): DmBeat[] {
  const { surface, reply, ...rest } = beat;
  const newest = surface.notifications[0]?.sender.id;
  const senders = new Map<string, DmBeat>();
  // Newest first, as stored, and kept so: `dmThreads` reads a beat that way.
  for (const { sender, text } of surface.notifications) {
    const entry = senders.get(sender.id) ?? {
      ...rest,
      reply: sender.id === newest ? reply : null,
      surface: {
        clockTime: surface.clockTime,
        dateLabel: surface.dateLabel,
        sender,
        messages: [],
      },
    };
    entry.surface.messages.push({ text });
    senders.set(sender.id, entry);
  }
  return [...senders.values()];
}
