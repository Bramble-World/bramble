import { z } from 'zod';
import type {
  NewTurnSurface,
  ResolvedCalendarInvite,
  SurfaceCastMember,
  SurfacePerson,
} from './surfaces.types';
import {
  PLAN_DAYS,
  WEEKDAYS,
  resolveWhen,
  timeLabel,
  type PlanDay,
  type Weekday,
} from '@/lib/phone/soon/dates';

/**
 * A calendar invite in soon, the phone's calendar: someone the reader has met
 * invites them to something on a real date. Phone apps, phase 3.
 *
 * It arrives on the lock screen like a text, and the beat's choices answer it:
 * a choice that accepts carries the act `calendar_accept`, one that says no
 * `calendar_decline` (`src/lib/phone/acts.ts`), and accepting puts it on the
 * reader's calendar (`src/lib/phone/soon`).
 *
 * The date is real: the model says which words were used ("saturday", "in
 * three days", "the 14th") and the server works out the date in the reader's
 * time zone when the beat is written (`resolveWhen`), so the surface carries a
 * real `YYYY-MM-DD` the wall calendar can place. Never the model's arithmetic.
 */
export const CALENDAR_INVITE_TYPE = 'calendar_invite';
export const CALENDAR_INVITE_VERSION = 1;

const MAX_TITLE = 60;
const MAX_PLACE = 60;
const MAX_NOTE = 100;
const MAX_CLOCK = 16;
/** Named people going, besides the sender. Anyone else isn't named. */
export const MAX_GOING = 6;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const someone = z.object({ characterId: z.string().min(1), personId: z.string().min(1) });

/**
 * What is stored. People are ids, as on texts: the character is who the model
 * named, the person is who the reader knows. The date and time are already
 * worked out, with the zone they were worked out in.
 */
export const calendarInvitePayloadSchema = z.object({
  characterId: z.string().min(1),
  personId: z.string().min(1),
  title: z.string().min(1).max(MAX_TITLE),
  date: z.string().regex(DATE),
  time: z.string().regex(TIME).nullable(),
  timeZone: z.string().min(1).max(64),
  approximate: z.boolean(),
  place: z.string().min(1).max(MAX_PLACE).nullable(),
  note: z.string().min(1).max(MAX_NOTE).nullable(),
  going: z.array(someone).max(MAX_GOING),
  clockTime: z.string().max(MAX_CLOCK).nullable(),
});

export type CalendarInvitePayload = z.infer<typeof calendarInvitePayloadSchema>;

/** The model's half of the turn output that describes this surface. */
export type CalendarInviteModelFields = {
  inviteFromCharacterId: string | null;
  inviteTitle: string | null;
  inviteDay: PlanDay | null;
  inviteWeekday: Weekday | null;
  inviteInDays: number | null;
  inviteMonth: number | null;
  inviteDayOfMonth: number | null;
  inviteTime: string | null;
  invitePlace: string | null;
  inviteNote: string | null;
  inviteGoingCharacterIds: string[];
};

/** When "now" is, and where: what an invite's date is worked out against. */
export type PlanClock = {
  now: Date;
  /** The reader's IANA zone, or null (then UTC, marked approximate). */
  timeZone: string | null;
  /**
   * In a life (the life game): the date it is in the life, which the invite
   * is dated against in place of `now` (`resolveWhen`).
   */
  lifeDate?: string;
};

export { PLAN_DAYS, WEEKDAYS };

/**
 * Turns what the model wrote into something safe to store, or nothing.
 *
 * The sender must be someone in `cast` (the caller cuts it to people the
 * reader has met) and not the reader; whoever else is going is kept only if
 * they are too, never the reader or the sender, at most `MAX_GOING`. The date
 * must resolve (`resolveWhen`); a time that isn't one is dropped and the
 * invite kept. A title or a date missing, or anything too long, drops the
 * surface, and the beat plays as text. Without a clock (a caller that can't
 * date it) there is no invite.
 */
export function calendarInviteFromModel(
  fields: CalendarInviteModelFields,
  cast: SurfaceCastMember[],
  clockTime: string | null,
  clock: PlanClock | undefined
): NewTurnSurface | null {
  if (!clock) return null;
  const others = new Map(cast.filter((c) => !c.isSelf).map((c) => [c.id, c]));
  const from = others.get(fields.inviteFromCharacterId?.trim() ?? '');
  if (!from) return null;
  const title = fields.inviteTitle?.trim() ?? '';
  if (!title || title.length > MAX_TITLE) return null;
  if (!fields.inviteDay || !PLAN_DAYS.includes(fields.inviteDay)) return null;

  const when = resolveWhen(
    {
      day: fields.inviteDay,
      weekday:
        fields.inviteWeekday && WEEKDAYS.includes(fields.inviteWeekday)
          ? fields.inviteWeekday
          : null,
      inDays: fields.inviteInDays,
      month: fields.inviteMonth,
      dayOfMonth: fields.inviteDayOfMonth,
      time: fields.inviteTime,
    },
    clock.now,
    clock.timeZone,
    clock.lifeDate
  );
  if (!when) return null;

  const seen = new Set([from.id]);
  const going = fields.inviteGoingCharacterIds.flatMap((id) => {
    const member = others.get(id);
    if (!member || seen.has(member.id)) return [];
    seen.add(member.id);
    return [{ characterId: member.id, personId: member.personId }];
  });

  const payload: CalendarInvitePayload = {
    characterId: from.id,
    personId: from.personId,
    title,
    date: when.date,
    time: when.time,
    timeZone: when.timeZone,
    approximate: when.approximate,
    place: shortOrNull(fields.invitePlace, MAX_PLACE),
    note: shortOrNull(fields.inviteNote, MAX_NOTE),
    going: going.slice(0, MAX_GOING),
    clockTime: shortOrNull(clockTime, MAX_CLOCK),
  };
  const parsed = calendarInvitePayloadSchema.safeParse(payload);
  return parsed.success
    ? { type: CALENDAR_INVITE_TYPE, version: CALENDAR_INVITE_VERSION, payload: parsed.data }
    : null;
}

export function calendarInvitePersonIds(payload: CalendarInvitePayload): string[] {
  return [payload.personId, ...payload.going.map((g) => g.personId)];
}

/**
 * Looks the people up. A sender who no longer exists takes the invite with
 * them; someone going who no longer exists is left out.
 */
export function resolveCalendarInvite(
  payload: CalendarInvitePayload,
  people: ReadonlyMap<string, SurfacePerson>
): ResolvedCalendarInvite | null {
  const from = people.get(payload.personId);
  if (!from || from.isSelf) return null;
  const going = payload.going.flatMap((g) => {
    const person = people.get(g.personId);
    return person && !person.isSelf && person.id !== from.id ? [person] : [];
  });
  return {
    type: CALENDAR_INVITE_TYPE,
    from,
    title: payload.title,
    date: payload.date,
    time: payload.time,
    timeLabel: timeLabel(payload.time),
    timeZone: payload.timeZone,
    approximate: payload.approximate,
    place: payload.place,
    note: payload.note,
    going,
    clockTime: payload.clockTime,
  };
}

/** `A calendar invite from Maya: "party at maya's", 2026-12-12, 9:00 pm, at maya's place`. */
export function calendarInviteHistoryLine(surface: ResolvedCalendarInvite): string {
  return [
    `A calendar invite from ${surface.from.name}: "${surface.title}"`,
    surface.date,
    ...(surface.timeLabel ? [surface.timeLabel] : []),
    ...(surface.place ? [`at ${surface.place}`] : []),
    ...(surface.going.length ? [`with ${surface.going.map((p) => p.name).join(', ')}`] : []),
  ].join(', ');
}

function shortOrNull(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}
