import { z } from 'zod';

/**
 * A life's group chats (the life game, unit B2b): named group threads in the
 * texts app (friends, family) with several of the life's people in them.
 *
 * Kept with the life (`storyline_sessions.life_groups`), so the same group is
 * the same thread beat after beat. Members are the life's characters, by id,
 * and only ever people already in its cast. Pure.
 */
export type LifeGroup = {
  /** Stable for the life: what a `group_messages` surface names. */
  id: string;
  /** Lowercase, as a phone shows a group's name. */
  name: string;
  /** Character ids of who is in it, never the character themselves. */
  members: string[];
};

/** The most group chats a life keeps. */
export const MAX_GROUPS = 8;
export const MAX_GROUP_NAME = 40;
/** A group is at least this many people beside the character. */
export const MIN_GROUP_MEMBERS = 2;

const groupsSchema = z.array(
  z.object({ id: z.string().min(1), name: z.string().min(1), members: z.array(z.string()) })
);

/** Stored groups, or none when there are none or they can't be read. */
export function readGroups(value: unknown): LifeGroup[] {
  const parsed = groupsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** A group's name as kept: one line, lowercase. Null when it isn't one. */
export function tidyGroupName(name: string | null | undefined): string | null {
  const tidied = (name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return tidied && tidied.length <= MAX_GROUP_NAME ? tidied : null;
}

/**
 * The group a beat's messages are in, and the life's groups with it in place.
 *
 * The writer names an existing group by its id, or a new one by name with who
 * is in it. A name the life already has is that group, so one is never
 * started twice. Whoever sends to a group is in it from then on. A new group
 * needs a name and at least `MIN_GROUP_MEMBERS` people, and is never started
 * past `MAX_GROUPS`. Null when there is no group to put the messages in: the
 * caller then shows them as ordinary texts.
 */
export function placeGroup(
  groups: readonly LifeGroup[],
  written: {
    groupId: string | null;
    name: string | null;
    members: readonly string[];
    senders: readonly string[];
  },
  newId: () => string
): { group: LifeGroup; groups: LifeGroup[] } | null {
  const name = tidyGroupName(written.name);
  const existing =
    groups.find((group) => group.id === written.groupId) ??
    (name ? groups.find((group) => group.name === name) : undefined);
  if (existing) {
    const members = [...new Set([...existing.members, ...written.senders])];
    const group = { ...existing, members };
    return { group, groups: groups.map((g) => (g.id === group.id ? group : g)) };
  }
  const members = [...new Set([...written.members, ...written.senders])];
  if (!name || members.length < MIN_GROUP_MEMBERS || groups.length >= MAX_GROUPS) return null;
  const group = { id: newId(), name, members };
  return { group, groups: [...groups, group] };
}
