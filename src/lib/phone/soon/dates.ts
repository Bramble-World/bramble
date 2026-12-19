/**
 * soon's real dates: where a plan the story makes lands on the player's own
 * calendar. Pure.
 *
 * The calendar shows the real month, so "party at maya's saturday" is on the
 * real coming Saturday in the player's time zone (`users.time_zone`, from the
 * app's `X-Bramble-Timezone` header). The model never does the arithmetic: it
 * says which words were used (`PlanWhen`: "saturday", "in three days", "the
 * 14th") and this works out the date, against the moment the story made the
 * plan. Without a stored time zone it is worked out in UTC and marked
 * approximate, so a later reader knows the day may be off by one.
 *
 * Dates are calendar dates (`YYYY-MM-DD`), counted on the calendar and never
 * through instants, so daylight saving can't move a plan to another day.
 */

export const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Which words said when: the model's half, resolved here. */
export const PLAN_DAYS = ['today', 'tomorrow', 'weekday', 'in_days', 'date'] as const;
export type PlanDay = (typeof PLAN_DAYS)[number];

/**
 * When a plan is, as the story said it. Every field but `day` is null unless
 * `day` needs it: `weekday` for `weekday`, `inDays` for `in_days`, `dayOfMonth`
 * (and `month`, when it was said) for `date`. `time` is 24-hour `HH:MM`.
 */
export type PlanWhen = {
  day: PlanDay;
  weekday: Weekday | null;
  inDays: number | null;
  month: number | null;
  dayOfMonth: number | null;
  time: string | null;
};

/** A plan's real local date and time: what is stored and shown. */
export type ResolvedWhen = {
  /** `YYYY-MM-DD`, in `timeZone`. */
  date: string;
  /** 24-hour `HH:MM`, or null when no time was said. */
  time: string | null;
  /** The IANA zone it was worked out in: the player's, or `UTC`. */
  timeZone: string;
  /** Worked out in UTC because the player's zone wasn't known: the day may be off by one. */
  approximate: boolean;
};

/** The furthest ahead a plan may be: past this, it's not a plan the calendar shows. */
export const MAX_DAYS_AHEAD = 366;
/** The furthest `in_days` reaches. "In a month or two" is not a date. */
export const MAX_IN_DAYS = 60;

const MAX_TIME_ZONE = 64;
const TIME_ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;

/**
 * Whether `name` is an IANA time zone this server knows: the shape first (so
 * nothing odd reaches `Intl`), then `Intl` itself, which throws on an unknown
 * zone. `UTC` passes; an offset like `+05:00` or `GMT+5` doesn't.
 */
export function isTimeZone(name: string): boolean {
  if (name.length === 0 || name.length > MAX_TIME_ZONE || !TIME_ZONE_SHAPE.test(name)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number };

function localParts(at: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function ymd(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** `YYYY-MM-DD` as a UTC midnight, for counting days only. */
function asUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** The calendar date `days` after `date` (before, when negative). */
export function addDays(date: string, days: number): string {
  const at = asUtc(date);
  at.setUTCDate(at.getUTCDate() + days);
  return ymd(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((asUtc(to).getTime() - asUtc(from).getTime()) / 86_400_000);
}

/** 0 (sunday) to 6 (saturday). */
export function weekdayOf(date: string): number {
  return asUtc(date).getUTCDay();
}

/**
 * The zone's canonical spelling (`america/new_york` → `America/New_York`), or
 * null when it isn't one (`isTimeZone`).
 */
export function canonicalTimeZone(name: string): string | null {
  if (!isTimeZone(name)) return null;
  return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
}

/** The local date it is at `now` in `timeZone`: `YYYY-MM-DD`. */
export function localDate(now: Date, timeZone: string): string {
  const p = localParts(now, timeZone);
  return ymd(p.year, p.month, p.day);
}

/** `YYYY-MM` of a date. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** The first and last date of a `YYYY-MM` month. */
export function monthBounds(month: string): { first: string; last: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: ymd(y, m, 1), last: ymd(y, m, last) };
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Whether `month` reads as `YYYY-MM`, in years a calendar would show. */
export function isMonth(month: string): boolean {
  const match = MONTH.exec(month);
  if (!match) return false;
  const year = Number(match[1]);
  return year >= 2000 && year <= 2100;
}

/** Whether `y-m-d` is a real date (the 30th of February isn't). */
function realDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(day) || day < 1 || month < 1 || month > 12) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** A time as `HH:MM`, or null when it isn't one. "9:00" → "09:00"; "25:00" → null. */
export function cleanTime(value: string | null | undefined): string | null {
  const match = TIME.exec(value?.trim() ?? '');
  return match ? `${pad(Number(match[1]))}:${match[2]}` : null;
}

/** How a time reads on the calendar: "21:00" → "9:00 pm", "00:30" → "12:30 am". */
export function timeLabel(time: string | null): string | null {
  if (!time) return null;
  const [h, m] = time.split(':').map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${pad(m)} ${h < 12 ? 'am' : 'pm'}`;
}

/**
 * The date a plan is on, from what the story said and when it said it, in
 * `timeZone` (the player's), or in UTC marked approximate when that's null or
 * not a zone. Null when the words don't make a date: a weekday with no
 * weekday, "in 0 days", the 31st of a month that hasn't one, or further off
 * than `MAX_DAYS_AHEAD`.
 *
 * - `today`: today, whatever the time (a plan for 9 pm made at 10 pm is still tonight's).
 * - `tomorrow`: the next day.
 * - `weekday`: the next one strictly after today. "saturday", said on a
 *   saturday, is the next one, a week away: today would have been "today" or
 *   "tonight". The same as the design's calendar.
 * - `in_days`: that many days on, 1 to `MAX_IN_DAYS`.
 * - `date`: the `dayOfMonth` of `month` (1-12), the next time that date comes,
 *   today included; without a month, this month's if it hasn't passed, else
 *   the next month that has that day.
 */
export function resolveWhen(
  when: PlanWhen,
  now: Date,
  timeZone: string | null,
  /**
   * The date it is in a life (the life game), `YYYY-MM-DD`: "saturday" is the
   * life's coming Saturday, never the real one. Given, `now` and `timeZone`
   * are not read: a life's date has no zone (stored as `UTC`) and is exact.
   */
  lifeDate?: string
): ResolvedWhen | null {
  if (lifeDate !== undefined) {
    const date = dateFor(when, lifeDate);
    if (date === null) return null;
    const ahead = daysBetween(lifeDate, date);
    if (ahead < 0 || ahead > MAX_DAYS_AHEAD) return null;
    return { date, time: cleanTime(when.time), timeZone: 'UTC', approximate: false };
  }
  const known = timeZone !== null && isTimeZone(timeZone);
  const zone = known ? timeZone : 'UTC';
  const today = localDate(now, zone);
  const date = dateFor(when, today);
  if (date === null) return null;
  const ahead = daysBetween(today, date);
  if (ahead < 0 || ahead > MAX_DAYS_AHEAD) return null;
  return { date, time: cleanTime(when.time), timeZone: zone, approximate: !known };
}

function dateFor(when: PlanWhen, today: string): string | null {
  switch (when.day) {
    case 'today':
      return today;
    case 'tomorrow':
      return addDays(today, 1);
    case 'weekday': {
      const target = when.weekday ? WEEKDAYS.indexOf(when.weekday) : -1;
      if (target < 0) return null;
      const ahead = (target - weekdayOf(today) + 7) % 7 || 7;
      return addDays(today, ahead);
    }
    case 'in_days': {
      const n = when.inDays;
      if (n === null || !Number.isInteger(n) || n < 1 || n > MAX_IN_DAYS) return null;
      return addDays(today, n);
    }
    case 'date':
      return nextDate(today, when.month, when.dayOfMonth);
  }
}

function nextDate(today: string, month: number | null, day: number | null): string | null {
  if (day === null || !Number.isInteger(day) || day < 1 || day > 31) return null;
  const [y, m] = today.split('-').map(Number);
  if (month !== null) {
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    // This year's, if it's real and not past; else next year's (the 29th of
    // February waits for a leap year only as far as MAX_DAYS_AHEAD allows).
    for (const year of [y, y + 1]) {
      if (!realDate(year, month, day)) continue;
      const date = ymd(year, month, day);
      if (date >= today) return date;
    }
    return null;
  }
  // No month said: the next month (this one first) that has that day.
  for (let step = 0; step < 12; step += 1) {
    const year = y + Math.floor((m - 1 + step) / 12);
    const mon = ((m - 1 + step) % 12) + 1;
    if (!realDate(year, mon, day)) continue;
    const date = ymd(year, mon, day);
    if (date >= today) return date;
  }
  return null;
}

/**
 * The instant a local date and time is in `timeZone`, for whatever later
 * starts a story beat on a plan's day. A time that doesn't exist (lost to the
 * clocks going forward) reads as the same wall time after the change. Null
 * without a time.
 */
export function startsAt(date: string, time: string | null, timeZone: string): Date | null {
  if (!time) return null;
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (instant: number) => {
    const p = localParts(new Date(instant), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - instant;
  };
  const first = wanted - offsetAt(wanted);
  const second = wanted - offsetAt(first);
  const reads = (instant: number) => {
    const p = localParts(new Date(instant), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) === wanted;
  };
  if (reads(second)) return new Date(second);
  if (reads(first)) return new Date(first);
  // In the gap the clocks skipped: the later reading is the wall time after it.
  return new Date(Math.max(first, second));
}
