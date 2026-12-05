import { z } from 'zod';
import type {
  NewTurnSurface,
  ResolvedDmMessages,
  SurfaceCastMember,
  SurfacePerson,
} from './surfaces.types';
import type { ImessageModelFields } from './imessage.surface';

/**
 * DMs: messages in the phone's social app (our own brand, Instagram-like),
 * from one person, arriving on the lock screen like texts and opening their
 * thread in that app. Phone apps, phase 1.
 *
 * The same rules as texts on purpose (`imessage.surface.ts`): one message per
 * line, newest first, at most three, and a sender only ever someone the reader
 * has met and never the reader. What differs is that a DM beat is one thread:
 * every message is from the same person, so the sender is stored once.
 */
export const DM_TYPE = 'dm_messages';
export const DM_VERSION = 1;

/** As many as a lock screen stacks for texts. */
export const MAX_DMS = 3;
const MAX_TEXT = 240;
const MAX_CLOCK = 16;
const MAX_DATE = 40;

/**
 * What is stored. The sender is both ids, as on texts: the character is who
 * the model named, the person is who the reader knows, so a thread can follow
 * them across stories (`GET /api/v1/me/phone/dms`).
 */
export const dmPayloadSchema = z.object({
  characterId: z.string().min(1),
  personId: z.string().min(1),
  clockTime: z.string().max(MAX_CLOCK).nullable(),
  dateLabel: z.string().max(MAX_DATE).nullable(),
  messages: z
    .array(z.object({ text: z.string().min(1).max(MAX_TEXT) }))
    .min(1)
    .max(MAX_DMS),
});

export type DmPayload = z.infer<typeof dmPayloadSchema>;

/**
 * The model writes DMs in the same fields as texts (`notifications`), so the
 * turn schema grows by one enum value and nothing else. The newest message's
 * sender is the thread; anything from anyone else is dropped, as a DM thread
 * has one person in it.
 */
export function dmFromModel(
  fields: ImessageModelFields,
  cast: SurfaceCastMember[]
): NewTurnSurface | null {
  const senders = new Map(cast.filter((c) => !c.isSelf).map((c) => [c.id, c]));

  const written = fields.notifications.flatMap((n) => {
    const sender = senders.get(n.senderCharacterId);
    return sender ? asSeparateMessages(n.text).map((text) => ({ sender, text })) : [];
  });
  const from = written[0]?.sender;
  if (!from) return null;

  const messages = written
    .filter((m) => m.sender.id === from.id && m.text.length > 0 && m.text.length <= MAX_TEXT)
    .slice(0, MAX_DMS)
    .map((m) => ({ text: m.text }));
  if (messages.length === 0) return null;

  const payload: DmPayload = {
    characterId: from.id,
    personId: from.personId,
    clockTime: shortOrNull(fields.clockTime, MAX_CLOCK),
    dateLabel: shortOrNull(fields.dateLabel, MAX_DATE),
    messages,
  };
  return { type: DM_TYPE, version: DM_VERSION, payload };
}

/** One message per line, newest first, as on texts (`imessage.surface.ts`). */
function asSeparateMessages(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .reverse();
}

export function dmPersonIds(payload: DmPayload): string[] {
  return [payload.personId];
}

/** Looks the sender up. A sender who no longer exists takes the surface with them. */
export function resolveDm(
  payload: DmPayload,
  people: ReadonlyMap<string, SurfacePerson>
): ResolvedDmMessages | null {
  const sender = people.get(payload.personId);
  if (!sender || sender.isSelf) return null;
  return {
    type: DM_TYPE,
    clockTime: payload.clockTime,
    dateLabel: payload.dateLabel,
    sender,
    messages: payload.messages.map((m) => ({ text: m.text })),
  };
}

/** `In your DMs — Maya: "…"; "…"`, oldest first so it reads in order. */
export function dmHistoryLine(surface: ResolvedDmMessages): string {
  const messages = [...surface.messages]
    .reverse()
    .map((m) => `"${m.text}"`)
    .join('; ');
  return `In your DMs — ${surface.sender.name}: ${messages}`;
}

function shortOrNull(value: string | null, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}
