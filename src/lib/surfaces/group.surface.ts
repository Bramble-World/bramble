import { z } from 'zod';
import type { ImessageModelFields } from './imessage.surface';
import type {
  NewTurnSurface,
  ResolvedGroupMessages,
  SurfaceCastMember,
  SurfacePerson,
} from './surfaces.types';

/**
 * A group chat: messages in a named group thread in the texts app (friends,
 * family), from several people. The life game, unit B2b: only a life's writer
 * is offered it, and only an app that plays lives is ever sent one.
 *
 * The same rules as texts (`imessage.surface.ts`): one message per line,
 * newest first, a sender only ever someone in the cast and never the reader.
 * What differs is the thread: every message is in one named group, which is
 * kept with the life (`src/lib/life/groups.ts`), so the same group is the
 * same thread beat after beat.
 */
export const GROUP_TYPE = 'group_messages';
export const GROUP_VERSION = 1;

/** One more than a lock screen stacks for one person's texts: a group talks over itself. */
export const MAX_GROUP_MESSAGES = 4;
const MAX_TEXT = 240;
const MAX_CLOCK = 16;
const MAX_DATE = 40;
const MAX_NAME = 40;
/** More than a life's cast can ever be (`MAX_LIFE_CAST`): a bound, not a rule. */
const MAX_MEMBERS = 40;

/**
 * What is stored. The group by its id in the life, with its name as it was
 * when the beat was written; senders as both ids, as on texts.
 */
export const groupPayloadSchema = z.object({
  clockTime: z.string().max(MAX_CLOCK).nullable(),
  dateLabel: z.string().max(MAX_DATE).nullable(),
  groupId: z.string().min(1),
  groupName: z.string().min(1).max(MAX_NAME),
  messages: z
    .array(
      z.object({
        characterId: z.string().min(1),
        personId: z.string().min(1),
        text: z.string().min(1).max(MAX_TEXT),
      })
    )
    .min(1)
    .max(MAX_GROUP_MESSAGES),
  /**
   * Everyone in the group when the beat was written, the senders included, as
   * person ids: who the app lists in the thread's header (unit B2c). Absent on
   * a surface stored before it was kept: the senders are all that is known.
   */
  memberIds: z.array(z.string().min(1)).max(MAX_MEMBERS).optional(),
});

export type GroupPayload = z.infer<typeof groupPayloadSchema>;

/** One message per line, newest first, as on texts. */
function asSeparateMessages(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .reverse();
}

/** The cast members whose messages would be kept, in the order written: who is sending. */
export function groupSenders(fields: ImessageModelFields, cast: SurfaceCastMember[]): string[] {
  const senders = new Set(cast.filter((c) => !c.isSelf).map((c) => c.id));
  return [
    ...new Set(
      fields.notifications.map((n) => n.senderCharacterId).filter((id) => senders.has(id))
    ),
  ];
}

/**
 * Turns what the model wrote into something safe to store, or nothing. The
 * model writes a group's messages in the same fields as texts
 * (`notifications`); the group itself is the caller's, already placed in the
 * life (`placeGroup`). A message survives only if its sender is in `cast` and
 * is not the reader; a surface with none left is no surface.
 */
export function groupFromModel(
  fields: ImessageModelFields,
  cast: SurfaceCastMember[],
  group: { id: string; name: string; members?: readonly string[] }
): NewTurnSurface | null {
  const senders = new Map(cast.filter((c) => !c.isSelf).map((c) => [c.id, c]));
  const messages = fields.notifications
    .flatMap((n) =>
      asSeparateMessages(n.text).map((text) => ({ sender: senders.get(n.senderCharacterId), text }))
    )
    .filter((m) => m.sender && m.text.length > 0 && m.text.length <= MAX_TEXT)
    .slice(0, MAX_GROUP_MESSAGES)
    .map((m) => ({ characterId: m.sender!.id, personId: m.sender!.personId, text: m.text }));
  if (messages.length === 0) return null;
  // Everyone in the group (its members are character ids, `groups.ts`), and
  // whoever sent: only ever people in the cast, never the reader.
  const memberIds = [
    ...new Set([
      ...(group.members ?? []).flatMap((id) => senders.get(id)?.personId ?? []),
      ...messages.map((m) => m.personId),
    ]),
  ].slice(0, MAX_MEMBERS);

  const parsed = groupPayloadSchema.safeParse({
    clockTime: shortOrNull(fields.clockTime, MAX_CLOCK),
    dateLabel: shortOrNull(fields.dateLabel, MAX_DATE),
    groupId: group.id,
    groupName: group.name,
    messages,
    memberIds,
  });
  return parsed.success ? { type: GROUP_TYPE, version: GROUP_VERSION, payload: parsed.data } : null;
}

export function groupPersonIds(payload: GroupPayload): string[] {
  return [...payload.messages.map((m) => m.personId), ...(payload.memberIds ?? [])];
}

/**
 * Looks the senders and the members up. A message whose sender is gone is
 * dropped; with none left, no surface.
 */
export function resolveGroup(
  payload: GroupPayload,
  people: ReadonlyMap<string, SurfacePerson>
): ResolvedGroupMessages | null {
  const messages = payload.messages.flatMap((m) => {
    const sender = people.get(m.personId);
    return sender && !sender.isSelf ? [{ sender, text: m.text }] : [];
  });
  if (messages.length === 0) return null;
  // Members who can still be read, never the reader; a sender is always one.
  const members = new Map<string, SurfacePerson>();
  for (const id of [...(payload.memberIds ?? []), ...payload.messages.map((m) => m.personId)]) {
    const person = people.get(id);
    if (person && !person.isSelf) members.set(person.id, person);
  }
  return {
    type: GROUP_TYPE,
    clockTime: payload.clockTime,
    dateLabel: payload.dateLabel,
    group: { id: payload.groupId, name: payload.groupName },
    members: [...members.values()],
    messages,
  };
}

/** `In the group chat "lunch table", Maya: "…"; Theo: "…"`, oldest first. */
export function groupHistoryLine(surface: ResolvedGroupMessages): string {
  const messages = [...surface.messages]
    .reverse()
    .map((m) => `${m.sender.name}: "${m.text}"`)
    .join('; ');
  return `In the group chat "${surface.group.name}", ${messages}`;
}

function shortOrNull(value: string | null, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}
