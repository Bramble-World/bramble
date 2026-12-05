import { firstName, names } from '@/lib/life/shown';
import type { ResolvedDmMessages, SurfacePerson } from '@/lib/surfaces';

/**
 * The DM app's history, assembled from the beats the player has played. Pure:
 * `dms.service.ts` reads, this decides what is shown.
 *
 * There is no store of DMs. A thread is every DM beat from one person, across
 * every story of the player's, and the reply the player sent from each: the
 * turns and their surfaces are the only copy, so deleting a story (or the
 * account) deletes its DMs with it, and nothing here can outlive what it was
 * built from.
 */

/** One DM beat as read: the surface, the beat it was on, and what was picked. */
export type DmBeat = {
  turnId: string;
  sessionId: string;
  storylineId: string;
  /** When the beat was written: when their messages arrived. */
  arrivedAt: Date;
  /** When the beat was answered, or null while it's open. */
  answeredAt: Date | null;
  isEnding: boolean;
  /** The words the player sent with the choice they picked, or null (an action, or not answered). */
  reply: string | null;
  /**
   * One person's messages on the beat. A DM surface as it is; the texts app
   * (`texts.ts`) reads each sender's texts on a beat as one of these.
   */
  surface: Pick<ResolvedDmMessages, 'clockTime' | 'dateLabel' | 'sender' | 'messages'>;
};

export type DmMessage = {
  from: 'them' | 'you';
  text: string;
  at: Date;
  clockTime: string | null;
  dateLabel: string | null;
  storylineId: string;
  turnId: string;
};

export type DmThread = {
  person: SurfacePerson;
  /** Oldest first. */
  messages: DmMessage[];
  /** Their newest message is on a beat the player hasn't answered yet. */
  unread: boolean;
};

/**
 * Every thread, newest first by its last message. `unmetIn` gives, per
 * session, the first names of people in that story the player hasn't met by
 * where they are in it (`unmetNames`): a message naming one is left out, as
 * the beat writer leaves out a standing that names one (`withoutUnmet`).
 */
export function dmThreads(
  beats: readonly DmBeat[],
  unmetIn: ReadonlyMap<string, readonly string[]>
): DmThread[] {
  const byPerson = new Map<string, { person: SurfacePerson; beats: DmBeat[] }>();
  // Oldest first, whatever order they came in.
  const ordered = [...beats].sort((a, b) => a.arrivedAt.getTime() - b.arrivedAt.getTime());
  for (const beat of ordered) {
    const sender = beat.surface.sender;
    // Never the player: nobody DMs themselves (`resolveDm` already refuses it).
    if (sender.isSelf) continue;
    const entry = byPerson.get(sender.id) ?? { person: sender, beats: [] };
    entry.beats.push(beat);
    byPerson.set(sender.id, entry);
  }

  const threads: DmThread[] = [];
  for (const { person, beats: theirs } of byPerson.values()) {
    const messages: DmMessage[] = [];
    let unread = false;
    for (const beat of theirs) {
      // The sender is met by their own DM, whatever the timeline says (a story
      // for two's partner can message first).
      const own = firstName(person.name).toLowerCase();
      const unmet = (unmetIn.get(beat.sessionId) ?? []).filter((n) => n.toLowerCase() !== own);
      const shown = (text: string) => !unmet.some((name) => names(text, name));
      const base = {
        clockTime: beat.surface.clockTime,
        dateLabel: beat.surface.dateLabel,
        storylineId: beat.storylineId,
        turnId: beat.turnId,
      };
      // Stored newest first, as the lock screen stacks them; a thread reads down.
      const theirMessages = [...beat.surface.messages]
        .reverse()
        .filter((m) => shown(m.text))
        .map((m) => ({ ...base, from: 'them' as const, text: m.text, at: beat.arrivedAt }));
      messages.push(...theirMessages);
      const reply = beat.reply?.trim();
      if (reply && beat.answeredAt && shown(reply)) {
        messages.push({ ...base, from: 'you', text: reply, at: beat.answeredAt });
      }
      // Only the newest beat decides: anything older has been answered.
      unread = theirMessages.length > 0 && beat.answeredAt === null && !beat.isEnding;
    }
    if (messages.length === 0) continue;
    // In time order: two stories with the same person can interleave, a beat in
    // one written before the reply to the other. Stable, so a beat's own order holds.
    messages.sort((a, b) => a.at.getTime() - b.at.getTime());
    // A reply sent after their newest message means it has been answered.
    if (messages.at(-1)!.from === 'you') unread = false;
    threads.push({ person, messages, unread });
  }

  return threads.sort((a, b) => b.messages.at(-1)!.at.getTime() - a.messages.at(-1)!.at.getTime());
}
