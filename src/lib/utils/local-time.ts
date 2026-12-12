/**
 * Wall-clock time in a player's time zone (an IANA name, from their push
 * device). Pure: what the reply and push timing build on (pauses.ts,
 * push.policy.ts).
 */

export type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

export function localParts(at: Date, timeZone: string): LocalParts {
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

/** The local date at `at` in `timeZone`, as `YYYY-MM-DD`. */
export function localDate(at: Date, timeZone: string): string {
  const { year, month, day } = localParts(at, timeZone);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The local hour at `at` in `timeZone`, 0–23. */
export function localHour(at: Date, timeZone: string): number {
  return localParts(at, timeZone).hour;
}

/**
 * The instant that reads as this local date and time in `timeZone`. `day` may
 * run past the month's end and `minute` past the hour (Date.UTC rolls them
 * over). Corrected once for the zone's offset at the result, which covers
 * daylight-saving changes.
 */
export function atLocal(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (instant: number) => {
    const p = localParts(new Date(instant), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - instant;
  };
  let instant = wanted - offsetAt(wanted);
  instant = wanted - offsetAt(instant);
  return new Date(instant);
}

/** The local hour of each instant in `timeZone`, 0–23: one formatter for them all. */
export function localHoursOf(instants: ReadonlyArray<Date>, timeZone: string): number[] {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
  return instants.map((at) => Number(format.format(at)));
}

/**
 * The lock screen's clock and date at `at` where the player is, as a beat's
 * surface carries them: "1:47" (12-hour, no am or pm) and "Saturday, June
 * 14". For a beat the server writes on its own time (a due reply, a morning
 * text, a reach-out), which shows the real time it arrived.
 */
export function lockScreenClock(
  at: Date,
  timeZone: string
): { clockTime: string; dateLabel: string } {
  const { hour, minute } = localParts(at, timeZone);
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(at);
  return {
    clockTime: `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')}`,
    dateLabel,
  };
}
