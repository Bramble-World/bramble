import { z } from 'zod';
import type {
  NewTurnSurface,
  ResolvedEmail,
  SurfaceCastMember,
  SurfacePerson,
} from './surfaces.types';

export const EMAIL_TYPE = 'email';
export const EMAIL_VERSION = 1;

const MAX_FROM = 60;
const MAX_TIME = 16;
const MAX_SUBJECT = 120;
const MAX_BODY = 1200;

/**
 * What the prompt asks an email body to be: a few short paragraphs, the way
 * one reads on a laptop screen. Advisory, as `MAX_NOTIFICATION_CHARS` is; the
 * hard ceiling is `MAX_BODY`.
 */
export const EMAIL_BODY_CHARS = 600;

/**
 * What is stored. An email comes from someone the reader has met (both ids, as
 * a text's sender: the person is looked up when it is shown, so a rename flows
 * through) or from a place: a school office, a landlord's company, an airline.
 * Exactly one of the two, so a name the model made up is never a sender.
 */
export const emailPayloadSchema = z
  .object({
    fromCharacterId: z.string().min(1).nullable(),
    fromPersonId: z.string().min(1).nullable(),
    fromName: z.string().min(1).max(MAX_FROM).nullable(),
    timeLabel: z.string().max(MAX_TIME).nullable(),
    subject: z.string().min(1).max(MAX_SUBJECT),
    body: z.string().min(1).max(MAX_BODY),
  })
  .refine(
    (p) =>
      (p.fromPersonId !== null && p.fromCharacterId !== null && p.fromName === null) ||
      (p.fromPersonId === null && p.fromCharacterId === null && p.fromName !== null),
    'An email is from one person in the cast or from one named place'
  );

export type EmailPayload = z.infer<typeof emailPayloadSchema>;

/** The model's half of the turn output that describes this surface. */
export type EmailModelFields = {
  /** The cast member who sent it, by id. Null when it is from a place. */
  emailFromCharacterId: string | null;
  /** Who it's from when it is not someone in the cast: "study abroad office". */
  emailFrom: string | null;
  emailTimeLabel: string | null;
  emailSubject: string | null;
  emailBody: string | null;
};

/**
 * Turns what the model wrote into something safe to store, or nothing.
 *
 * Sent by a cast member: they must be someone the reader has met (the caller
 * has already cut `cast` to them) and not the reader. Sent by a place: its
 * name is kept, as an inbox shows it. Given both, the person wins, so the
 * inbox never shows a name the model invented for someone it could name.
 * Anything missing or too long drops the surface; the beat plays as text.
 */
export function emailFromModel(
  fields: EmailModelFields,
  cast: SurfaceCastMember[]
): NewTurnSurface | null {
  const subject = fields.emailSubject?.trim() ?? '';
  const body = fields.emailBody?.trim() ?? '';
  if (!subject || subject.length > MAX_SUBJECT || !body || body.length > MAX_BODY) return null;

  const senders = new Map(cast.filter((c) => !c.isSelf).map((c) => [c.id, c]));
  const characterId = fields.emailFromCharacterId?.trim() || null;
  const named = fields.emailFrom?.trim() || null;

  let from: Pick<EmailPayload, 'fromCharacterId' | 'fromPersonId' | 'fromName'>;
  if (characterId !== null) {
    const sender = senders.get(characterId);
    // Someone the reader hasn't met, the reader, or a name where an id goes.
    if (!sender) return null;
    from = { fromCharacterId: sender.id, fromPersonId: sender.personId, fromName: null };
  } else if (named !== null && named.length <= MAX_FROM) {
    from = { fromCharacterId: null, fromPersonId: null, fromName: named };
  } else {
    return null;
  }

  const payload: EmailPayload = {
    ...from,
    timeLabel: shortOrNull(fields.emailTimeLabel, MAX_TIME),
    subject,
    body,
  };
  return { type: EMAIL_TYPE, version: EMAIL_VERSION, payload };
}

export function emailPersonIds(payload: EmailPayload): string[] {
  return payload.fromPersonId ? [payload.fromPersonId] : [];
}

/** Looks the sender up. An email whose sender no longer exists is not shown. */
export function resolveEmail(
  payload: EmailPayload,
  people: ReadonlyMap<string, SurfacePerson>
): ResolvedEmail | null {
  let from: string;
  let fromPerson: SurfacePerson | null = null;
  if (payload.fromPersonId) {
    const sender = people.get(payload.fromPersonId);
    if (!sender) return null;
    from = sender.name;
    fromPerson = { id: sender.id, name: sender.name, isSelf: sender.isSelf };
  } else {
    from = payload.fromName!;
  }
  return {
    type: EMAIL_TYPE,
    from,
    fromPerson,
    timeLabel: payload.timeLabel,
    subject: payload.subject,
    body: payload.body,
  };
}

/** `In your inbox — from Maya: "subject" — body`, so later beats remember it. */
export function emailHistoryLine(surface: ResolvedEmail): string {
  return `In your inbox — from ${surface.from}: "${surface.subject}" — ${surface.body.replace(/\s+/g, ' ')}`;
}

function shortOrNull(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}
