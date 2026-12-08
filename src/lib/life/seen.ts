/**
 * Who the player saw in a beat they played, for drift (stage 2, unit 1): the
 * people `last_seen_at` is set for when the beat's decision settles. Pure.
 *
 * Narrow on purpose: someone met once in a story's first scene and never again
 * must still drift, so being met somewhere in the story isn't being seen.
 */

/** A scripted or written event, as the beat-writer's timeline has it. */
type Beat = { narrativeOrder: number; participantCharacterIds: readonly string[] };

/** A surface on the beat, as resolved (only texts and DMs name a sender). */
type Surface =
  | { type: 'imessage_notifications'; notifications: ReadonlyArray<{ sender: { id: string } }> }
  | { type: 'dm_messages'; sender: { id: string } }
  | { type: string };

/**
 * The person ids seen in one answered beat:
 *
 * - the participants of the event the beat was written on (the latest reached
 *   before the answer moved the playhead) and of the event the answer moved it
 *   onto (the latest at or before `playheadOrder`): what was just lived through;
 * - the participants of the events the decision's consequences wrote;
 * - whoever sent the beat's texts or DMs.
 *
 * Never the player's own person.
 */
export function seenInBeat(input: {
  characters: ReadonlyArray<{ id: string; personId: string; isSelf: boolean }>;
  timeline: readonly Beat[];
  /** The session's playhead as the decision settles, before its own events raise it. */
  playheadOrder: number;
  /** Participants of the events this decision wrote, by character id. */
  writtenParticipantIds: readonly string[];
  surfaces: readonly Surface[];
}): string[] {
  const reached = [
    ...new Set(
      input.timeline.map((b) => b.narrativeOrder).filter((order) => order <= input.playheadOrder)
    ),
  ]
    .sort((a, b) => b - a)
    .slice(0, 2);
  const characterIds = new Set([
    ...input.timeline
      .filter((b) => reached.includes(b.narrativeOrder))
      .flatMap((b) => b.participantCharacterIds),
    ...input.writtenParticipantIds,
  ]);
  const self = new Set(input.characters.filter((c) => c.isSelf).map((c) => c.personId));
  const personIds = new Set(
    input.characters.filter((c) => characterIds.has(c.id)).map((c) => c.personId)
  );
  for (const surface of input.surfaces) {
    if (surface.type === 'imessage_notifications' && 'notifications' in surface) {
      for (const n of surface.notifications) personIds.add(n.sender.id);
    } else if (surface.type === 'dm_messages' && 'sender' in surface) {
      personIds.add(surface.sender.id);
    }
  }
  return [...personIds].filter((id) => !self.has(id));
}
