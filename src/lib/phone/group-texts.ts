import type { ResolvedGroupMessages, SurfacePerson } from '@/lib/surfaces';

/**
 * A life's group chats in the texts app (the life game, unit B2b), assembled
 * from the beats played. Pure: `texts.service.ts` reads, this decides.
 *
 * One thread per group (its id is stable for the life). A beat's messages go
 * in oldest first, each with who sent it; the reply the player sent from that
 * beat follows them, as their message to the group. Unread while the group's
 * newest beat is waiting for an answer. Nothing is stored: the beats and
 * their `group_messages` surfaces are the only copy.
 */

/** One beat of group messages as read: the surface, the beat it was on, and what was sent back. */
export type GroupBeat = {
  turnId: string;
  sessionId: string;
  storylineId: string;
  arrivedAt: Date;
  answeredAt: Date | null;
  /** The reply of the choice picked on the beat, or null. */
  reply: string | null;
  surface: ResolvedGroupMessages;
};

export type GroupMessage = {
  from: 'them' | 'you';
  /** Who sent it; null for the player's own. */
  sender: SurfacePerson | null;
  text: string;
  /** When the beat was written (theirs) or answered (the player's), for real. */
  at: Date;
  /** The life's clock and date on that beat. */
  clockTime: string | null;
  dateLabel: string | null;
  storylineId: string;
  turnId: string;
};

export type GroupThread = {
  /** The id, and the group's name as of its newest beat. */
  group: { id: string; name: string };
  /** Everyone who has sent to it. */
  senders: SurfacePerson[];
  /**
   * Everyone in it, never the reader: the members as of its newest beat, and
   * anyone who has ever sent to it (unit B2c).
   */
  members: SurfacePerson[];
  /** Oldest first. */
  messages: GroupMessage[];
  lastMessage: GroupMessage;
  unread: boolean;
};

/** Every group thread, newest first by its last message. `beats` oldest first. */
export function groupThreads(beats: readonly GroupBeat[]): GroupThread[] {
  const threads = new Map<string, GroupThread>();
  for (const beat of beats) {
    const { surface } = beat;
    const on = {
      clockTime: surface.clockTime,
      dateLabel: surface.dateLabel,
      storylineId: beat.storylineId,
      turnId: beat.turnId,
    };
    const messages: GroupMessage[] = [...surface.messages]
      .reverse()
      .map(({ sender, text }) => ({ from: 'them', sender, text, at: beat.arrivedAt, ...on }));
    if (beat.answeredAt && beat.reply) {
      messages.push({ from: 'you', sender: null, text: beat.reply, at: beat.answeredAt, ...on });
    }
    if (messages.length === 0) continue;
    const thread = threads.get(surface.group.id);
    const senders = new Map((thread?.senders ?? []).map((person) => [person.id, person]));
    for (const { sender } of surface.messages) senders.set(sender.id, sender);
    // The newest beat's members first, then anyone only an older beat knew.
    const members = new Map<string, SurfacePerson>();
    for (const person of [...(surface.members ?? []), ...senders.values()]) {
      members.set(person.id, person);
    }
    const all = [...(thread?.messages ?? []), ...messages];
    threads.set(surface.group.id, {
      group: { id: surface.group.id, name: surface.group.name },
      senders: [...senders.values()],
      members: [...members.values()],
      messages: all,
      lastMessage: all[all.length - 1],
      unread: beat.answeredAt === null,
    });
  }
  return [...threads.values()].sort(
    (a, b) => b.lastMessage.at.getTime() - a.lastMessage.at.getTime()
  );
}
