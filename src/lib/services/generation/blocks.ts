/**
 * Blocked (2026-12-11, the product owner's call): someone in a story can block
 * the reader, and it lasts. The beat's writer says who on the beat where it
 * happens (`blockedByCharacterId`, turn.prompt.ts); it is kept on that beat
 * (`story_turns.blocked_by_character_id`), and from then on every beat of the
 * playthrough is told who has blocked the reader ("## Blocked you") and is
 * refused if it has them send anything. It also lets the story end early
 * (`mayEndEarly`, story-phase.ts).
 *
 * Kept on the beat rather than in the consequence step's facts or standings,
 * for three reasons. It is known when the beat is written, where consequences
 * settle a beat late (and can be abandoned), so the very next beat is held to
 * it. A standing is a feeling carried across stories, and a block is a fact of
 * this one story: the same person can be in the reader's next story. And a
 * column can be checked in code, which a line of prose can't.
 *
 * Pure: no database, no clock.
 */

/** The fields of a written beat that say who something on it is from. */
type Written = {
  notifications?: ReadonlyArray<{ senderCharacterId?: string | null } | undefined> | null;
  emailFromCharacterId?: string | null;
  bankCharacterId?: string | null;
  inviteFromCharacterId?: string | null;
};

type Resolve = (handle: string | null | undefined) => string | undefined;

/**
 * Who has blocked the reader so far, oldest block first, and the 1-based
 * positions of the beats they did it on. Only people still in `cast`.
 */
export function blocksIn(
  turns: ReadonlyArray<{ blockedByCharacterId?: string | null }>,
  cast: ReadonlyArray<{ id: string }>
): { characterIds: string[]; beats: number[] } {
  const characterIds: string[] = [];
  const beats: number[] = [];
  turns.forEach((turn, i) => {
    const id = turn.blockedByCharacterId;
    if (!id || !cast.some((c) => c.id === id)) return;
    beats.push(i + 1);
    if (!characterIds.includes(id)) characterIds.push(id);
  });
  return { characterIds, beats };
}

/**
 * Whether a written beat has someone who blocked the reader send something:
 * a text or a DM, an email, money in tab or an invite. Such a beat is asked
 * for again, like one that breaks the length rules.
 */
export function writtenFromBlocked(
  output: Written,
  blocked: readonly string[],
  resolve: Resolve
): boolean {
  if (blocked.length === 0) return false;
  const from = [
    ...(output.notifications ?? []).map((n) => n?.senderCharacterId),
    output.emailFromCharacterId,
    output.bankCharacterId,
    output.inviteFromCharacterId,
  ];
  return from.some((handle) => {
    if (!handle) return false;
    return blocked.includes(resolve(handle) ?? handle);
  });
}

/**
 * Who the beat just written says blocks the reader, or null: someone in the
 * cast the reader has met, never the reader, and never the character another
 * player plays in a story for two (what they do is theirs to decide).
 */
export function blockOf(
  output: { blockedByCharacterId?: string | null },
  cast: ReadonlyArray<{ id: string; isSelf: boolean }>,
  resolve: Resolve,
  partnerCharacterId: string | null
): string | null {
  const id = resolve(output.blockedByCharacterId);
  if (!id || id === partnerCharacterId) return null;
  const character = cast.find((c) => c.id === id);
  return character && !character.isSelf ? id : null;
}
