import { monthsBetween } from './clock';

/**
 * Closeness fades by life-years (the life game, unit B2b). A life spans
 * decades, and someone the character hasn't had a situation with for years
 * drifts: slowly, and never all the way. Counted on the life's own clock,
 * never the real calendar (real-time drift never applies to a life's people).
 * Pure: `play.service.ts` reads and writes.
 */

/** How many whole life-years may pass without a situation with someone before they start to fade. */
export const FADE_AFTER_YEARS = 2;
/** Closeness lost for each whole life-year past that. */
export const FADE_PER_YEAR = 3;
/** Nobody fades below this. */
export const FADE_FLOOR = 15;
/** Family never fades below this: a mother you haven't called in a decade is still your mother. */
export const FAMILY_FADE_FLOOR = 45;

const FAMILY =
  /\b(mom|mum|mother|dad|father|parent|stepmom|stepdad|stepmother|stepfather|brother|sister|sibling|twin|stepbrother|stepsister|grandma|grandpa|grandmother|grandfather|grandparent|aunt|uncle|cousin|son|daughter|child|kid|baby|stepson|stepdaughter|grandson|granddaughter|grandchild|niece|nephew|husband|wife|spouse|mama|pop|papa)\b/;

/**
 * Whether what someone is to the character is a family tie. Someone else's
 * relation is nobody's ("your best friend's brother"), and an ex is history.
 */
export function isFamilyTie(relationship: string | null | undefined): boolean {
  const words = (relationship ?? '').toLowerCase().replace(/’/g, "'");
  if (!words || /\bex\b|\bex-|'s\s/.test(words)) return false;
  return FAMILY.test(words);
}

/**
 * The lowest fading can take someone. Family and the character's own
 * children keep the family floor by their kind (`cast-kind.ts`); for someone
 * with no kind, or a partner called a husband or wife, the words decide.
 */
export function fadeFloor(relationship: string | null | undefined, kind?: string | null): number {
  return kind === 'family' || kind === 'child' || isFamilyTie(relationship)
    ? FAMILY_FADE_FLOOR
    : FADE_FLOOR;
}

/**
 * The closeness owed to fading on `date` by someone last in a situation on
 * `seenOn` (both life dates): nothing for the first `FADE_AFTER_YEARS`, then
 * `FADE_PER_YEAR` for each whole life-year after.
 */
export function fadeOwed(seenOn: string, date: string): number {
  const years = Math.floor(monthsBetween(seenOn, date) / 12);
  return Math.max(0, years - FADE_AFTER_YEARS) * FADE_PER_YEAR;
}

/**
 * The step to take now, and the total taken since they were last seen. What
 * is owed, less what was already taken (`faded`), held to the floor: someone
 * already under it is left where they are. Asked twice for the same date it
 * takes nothing the second time, so a missed run is caught up by the next.
 */
export function fadeStep(input: {
  closeness: number;
  seenOn: string;
  date: string;
  faded: number;
  relationship: string | null | undefined;
  /** What kind of person they are (`cast-kind.ts`), when it is known. */
  kind?: string | null;
}): { step: number; faded: number } {
  const owed = fadeOwed(input.seenOn, input.date);
  const due = owed - input.faded;
  if (due <= 0) return { step: 0, faded: input.faded };
  const room = Math.max(0, input.closeness - fadeFloor(input.relationship, input.kind));
  return { step: Math.min(due, room), faded: owed };
}
