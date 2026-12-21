import { stageForAge, START_AGE } from './stages';

/**
 * A life's clock (the life game): the date it is in the life, and the age and
 * stage that follow from it.
 *
 * The life starts on a real day, which is the character's 16th birthday
 * (`storyline_sessions.life_started_on`), and its date runs forward with the
 * life, never with the calendar. Between two situations the writer says how
 * long passed (`Jump`); the server holds that to what a stage allows, moves
 * the date, and works the age and stage out from the date. Days are
 * `YYYY-MM-DD` strings with no time and no zone, and all the arithmetic is on
 * the calendar alone.
 */

/** What a stage allows of one jump (stage-end.ts). */
export type ClockLimit = { mostMonths?: number; notAfter?: string | null };

/** How long the writer says passed since the situation before. */
export type Jump = { amount: number; unit: 'days' | 'weeks' | 'months' | 'years' };
export const JUMP_UNITS = ['days', 'weeks', 'months', 'years'] as const;

/**
 * The most one jump may be, in months. Being 16 is two years in about twelve
 * situations, so it moves in weeks and months; later stages are longer and
 * move in months and years.
 */
export function maxJumpMonths(stage: number): number {
  return stage <= 1 ? 4 : 36;
}

type Day = { y: number; m: number; d: number };

function parse(day: string): Day {
  const [y, m, d] = day.split('-').map(Number);
  return { y, m, d };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const format = (day: Day) => `${pad(day.y, 4)}-${pad(day.m)}-${pad(day.d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function addDays(day: string, days: number): string {
  const { y, m, d } = parse(day);
  const at = new Date(Date.UTC(y, m - 1, d + days));
  return format({ y: at.getUTCFullYear(), m: at.getUTCMonth() + 1, d: at.getUTCDate() });
}

/** The same day of the month that many months on, or the month's last day. */
function addMonths(day: string, months: number): string {
  const { y, m, d } = parse(day);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return format({ y: year, m: month, d: Math.min(d, daysIn(year, month)) });
}

/** Whole months from one day to a later one (0 for the same or an earlier day). */
export function monthsBetween(from: string, to: string): number {
  if (to <= from) return 0;
  const a = parse(from);
  const b = parse(to);
  let months = (b.y - a.y) * 12 + (b.m - a.m);
  // Not a whole month until its day comes round (or the month runs out first).
  if (addMonths(from, months) > to) months -= 1;
  return Math.max(0, months);
}

/** Whole days from one day to a later one (0 for the same or an earlier day). */
export function daysBetween(from: string, to: string): number {
  if (to <= from) return 0;
  const a = parse(from);
  const b = parse(to);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000);
}

/** The character's age on a day of the life: 16 on the day it started. */
export function ageOn(startedOn: string, date: string): number {
  return START_AGE + Math.floor(monthsBetween(startedOn, date) / 12);
}

/**
 * Moves the clock by what the writer said, held to the stage's most and never
 * backwards, and says where that leaves the life: the date, the age and stage
 * on it, and the whole months that passed.
 */
export function advanceClock(
  clock: { startedOn: string; date: string },
  jump: Jump,
  stage: number,
  /** The least it must move, in months. Nothing asks for one now: a stage's time is paced by `limit`. */
  atLeastMonths = 0,
  /**
   * What the stage itself allows (stage-end.ts): the most months one jump
   * may be, and the last day this situation may be stamped with (`paceUntil`,
   * never past `stageEndsOn`), which outranks everything else here.
   */
  limit: ClockLimit = {}
): { date: string; age: number; stage: number; jumpMonths: number } {
  const most = Math.max(0, Math.min(maxJumpMonths(stage), limit.mostMonths ?? Infinity));
  const amount = Number.isFinite(jump.amount) ? Math.max(0, Math.floor(jump.amount)) : 0;
  let date = clock.date;
  if (jump.unit === 'years' || jump.unit === 'months') {
    const months = jump.unit === 'years' ? amount * 12 : amount;
    date = addMonths(clock.date, Math.min(months, most));
  } else {
    const days = jump.unit === 'weeks' ? amount * 7 : amount;
    // Held in days to the same most, so no unit is a way round it.
    date = addDays(clock.date, Math.min(days, 366 * 3));
    const ceiling = addMonths(clock.date, most);
    if (date > ceiling) date = ceiling;
  }
  const floor = addMonths(clock.date, atLeastMonths);
  if (date < floor) date = floor;
  // The stage's last day outranks the floor; the clock still never goes back.
  if (limit.notAfter && date > limit.notAfter) {
    date = limit.notAfter > clock.date ? limit.notAfter : clock.date;
  }
  const age = ageOn(clock.startedOn, date);
  return {
    date,
    age,
    stage: stageForAge(age).stage,
    jumpMonths: monthsBetween(clock.date, date),
  };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** The date as a lock screen shows it: "Thursday, March 4". */
export function dateLabelOf(day: string): string {
  const { y, m, d } = parse(day);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${weekday}, ${MONTHS[m - 1]} ${d}`;
}

/**
 * The day the character turns `age + 1`: the day the life started, that many
 * years on (a 29 February start keeps its birthday on the 28th in other years).
 */
export function nextBirthday(startedOn: string, age: number): string {
  return addMonths(startedOn, (age - START_AGE + 1) * 12);
}

/**
 * The latest date, and so the oldest age, the next beat can be stamped with,
 * whatever jump the writer asks for: the stage's cap away (or the least a long
 * stage must move, if that is further). The writer is told it, so it knows
 * the age its beat will carry before it writes a word.
 */
export function latestStamp(
  clock: { startedOn: string; date: string },
  stage: number,
  atLeastMonths = 0,
  limit: ClockLimit = {}
): { date: string; age: number } {
  const { date, age } = advanceClock(
    clock,
    { amount: maxJumpMonths(stage), unit: 'months' },
    stage,
    atLeastMonths,
    limit
  );
  return { date, age };
}

/** The date the writer's jump would have reached with no cap on it. */
export function dateAsked(clock: { startedOn: string; date: string }, jump: Jump): string {
  const amount = Number.isFinite(jump.amount) ? Math.max(0, Math.floor(jump.amount)) : 0;
  return jump.unit === 'years' || jump.unit === 'months'
    ? addMonths(clock.date, Math.min(jump.unit === 'years' ? amount * 12 : amount, 1200))
    : addDays(clock.date, Math.min(jump.unit === 'weeks' ? amount * 7 : amount, 36_600));
}

/**
 * The age the writer's jump would have reached with no cap on it: what it had
 * in mind when it wrote the beat, as against what the beat is stamped with.
 */
export function ageAsked(clock: { startedOn: string; date: string }, jump: Jump): number {
  return ageOn(clock.startedOn, dateAsked(clock, jump));
}
