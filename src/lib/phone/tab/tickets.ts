import { resolveWhen, weekdayOf, WEEKDAYS, type PlanWhen, type Weekday } from '../soon/dates';

/**
 * A ticket in tab and its plan in soon (phone apps, phases 2 and 3). Pure:
 * `soon/plans.ts` reads and writes, this decides.
 *
 * A ticket is a `purchase` that says what it's for (`what`, "2 tickets ·
 * ferry hall") or when (`eventLabel`, "tue, dec 15, 8 pm"). It is linked to a
 * plan in the same playthrough when the story ties them: the decision on the
 * ticket's own beat made the plan, the plan is on the day the ticket is for,
 * or they name the same thing. Never a guess between two: a ticket that fits
 * two plans equally stays unlinked, and a ticket whose day is known is never
 * linked to a plan on another day.
 *
 * Linked when either is stored, whichever comes second (the plan made by the
 * decision on the ticket's beat, an invite accepted later, or a ticket bought
 * for a plan already made), so nothing has to be written by the model: the
 * link is worked out from what the story already says, and it's kept on the
 * ticket (`planId`), read back with the plan when tab is read.
 */

/** A ticket as stored on its beat. */
export type Ticket = {
  merchant: string | null;
  what: string | null;
  eventLabel: string | null;
  /** The beat it was bought on, and when that beat was written. */
  turnId: string;
  writtenAt: Date;
};

/** A plan in the same playthrough, as soon stores it. */
export type TicketPlan = {
  id: string;
  title: string;
  place: string | null;
  /** `YYYY-MM-DD`, in `timeZone`. */
  date: string;
  timeZone: string;
  /** The beat whose decision made it, or whose invite it answered. */
  turnId: string;
};

/** Whether a purchase is a ticket: it says what it's for or when. */
export function isTicket(payload: {
  kind: string;
  what: string | null;
  eventLabel: string | null;
}): boolean {
  return payload.kind === 'purchase' && (payload.what !== null || payload.eventLabel !== null);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Each month and weekday spelled out, so "marathon", "sunset" or "wedding"
// never reads as one.
const MONTH_DAY =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i;
const NUMERIC = /\b(\d{1,2})\/(\d{1,2})\b/;
const WEEKDAY =
  /\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs?|rsday)?|fri(?:day)?|sat(?:urday)?)\b/i;

/**
 * The day an event label says, in the words people use, as soon reads a
 * plan's day (`PlanWhen`): "dec 15", "12/15", "tonight", "tomorrow",
 * "saturday". Null when it says no day.
 */
export function eventDay(label: string | null): PlanWhen | null {
  if (!label) return null;
  const text = label.toLowerCase();
  const none = { weekday: null, inDays: null, month: null, dayOfMonth: null, time: null };
  const named = MONTH_DAY.exec(text);
  if (named) {
    return {
      ...none,
      day: 'date',
      month: MONTHS.indexOf(named[1].slice(0, 3)) + 1,
      dayOfMonth: Number(named[2]),
    };
  }
  const numeric = NUMERIC.exec(text);
  if (numeric) {
    return { ...none, day: 'date', month: Number(numeric[1]), dayOfMonth: Number(numeric[2]) };
  }
  if (/\b(today|tonight)\b/.test(text)) return { ...none, day: 'today' };
  if (/\btomorrow\b/.test(text)) return { ...none, day: 'tomorrow' };
  const weekday = WEEKDAY.exec(text);
  if (weekday) {
    const found = WEEKDAYS.find((d) => d.startsWith(weekday[1].toLowerCase().slice(0, 3)));
    if (found) return { ...none, day: 'weekday', weekday: found as Weekday };
  }
  return null;
}

/** Words too common to tie a ticket to a plan. */
const COMMON = new Set([
  'ticket',
  'tickets',
  'the',
  'and',
  'with',
  'for',
  'your',
  'their',
  'night',
  'show',
  'party',
  'place',
]);

function words(...texts: Array<string | null>): Set<string> {
  return new Set(
    texts
      .flatMap((t) => (t ?? '').toLowerCase().split(/[^a-z0-9']+/))
      .map((w) => w.replace(/'s$/, ''))
      .filter((w) => w.length >= 3 && !COMMON.has(w))
  );
}

/**
 * How well a plan fits a ticket: null when it can't be the ticket's (another
 * day), otherwise a score, 0 meaning nothing ties them. The day counts most,
 * then being made on the ticket's beat, then a shared word.
 */
export function ticketFit(ticket: Ticket, plan: TicketPlan): number | null {
  const when = eventDay(ticket.eventLabel);
  const sameBeat = plan.turnId === ticket.turnId;
  let sameDay = false;
  if (when?.day === 'weekday') {
    // Only the weekday: "friday" bought on a friday may be tonight's.
    if (WEEKDAYS[weekdayOf(plan.date)] !== when.weekday) return null;
    sameDay = true;
  } else if (when?.day === 'date') {
    // A date said outright: never a plan on another day, nor one it can't be.
    const day = resolveWhen(when, ticket.writtenAt, plan.timeZone)?.date;
    if (day !== plan.date) return null;
    sameDay = true;
  } else if (when) {
    // "tonight", "tomorrow": counted from when the ticket's beat was written,
    // while a plan its decision made counts from the answer, which may be
    // after midnight. So it rules out another day only for any other plan.
    const day = resolveWhen(when, ticket.writtenAt, plan.timeZone)?.date;
    if (day !== plan.date && !sameBeat) return null;
    sameDay = day === plan.date;
  }
  const ticketWords = words(ticket.merchant, ticket.what);
  const shared = [...words(plan.title, plan.place)].some((w) => ticketWords.has(w));
  return (sameDay ? 4 : 0) + (sameBeat ? 2 : 0) + (shared ? 1 : 0);
}

/** The one plan a ticket is for, or null: nothing fits, or two fit as well. */
export function planForTicket(ticket: Ticket, plans: readonly TicketPlan[]): string | null {
  let best: { id: string; fit: number } | null = null;
  let tied = false;
  for (const plan of plans) {
    const fit = ticketFit(ticket, plan);
    if (fit === null || fit === 0) continue;
    if (!best || fit > best.fit) {
      best = { id: plan.id, fit };
      tied = false;
    } else if (fit === best.fit) {
      tied = true;
    }
  }
  return best && !tied ? best.id : null;
}
