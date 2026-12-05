import { firstName, names } from '@/lib/life/shown';
import type { SurfacePerson } from '@/lib/surfaces';
import { localDate, monthBounds, type ResolvedWhen } from './dates';
import type { PlanSource, PlanStatus } from './plans';

/**
 * soon's calendar, assembled from the plans the player's stories made. Pure:
 * `soon.service.ts` reads, this decides what is shown.
 *
 * - The month's plans, "coming up" (from today on, soonest first) and
 *   "earlier" (past, newest first). A plan the player said no to is never on
 *   the calendar.
 * - A plan is past once its day has gone by in its own zone, and stays, for
 *   life. A past plan from a story that has ended fades (`faded`) and names
 *   its story.
 * - Only people the player has met: the people on a plan had been met when
 *   it was made (`plansFromConsequence`, an invite's own cast), and a plan
 *   whose words name someone in its story they haven't met yet is left out,
 *   as on DMs and People.
 */

/** A plan as read: its row, its story, and its people looked up. */
export type StoredPlan = {
  id: string;
  sessionId: string;
  storylineId: string;
  storyTitle: string;
  /** Its story has ended. */
  storyEnded: boolean;
  source: PlanSource;
  status: PlanStatus;
  title: string;
  place: string | null;
  note: string | null;
  date: ResolvedWhen['date'];
  time: string | null;
  timeZone: string;
  approximate: boolean;
  /** Who invited the player, or null. */
  from: SurfacePerson | null;
  /** Everyone it's with, never the player. */
  people: SurfacePerson[];
  createdAt: Date;
};

export type CalendarPlan = Omit<StoredPlan, 'status'> & {
  status: Exclude<PlanStatus, 'declined'>;
  /** Past, from a story that has ended: show it faded, with its story's title. */
  faded: boolean;
};

export type SoonCalendar = {
  plans: CalendarPlan[];
  comingUp: CalendarPlan[];
  earlier: CalendarPlan[];
};

/** How many "coming up" and "earlier" list at most. */
export const MAX_LISTED = 20;

/**
 * The calendar for `month` (`YYYY-MM`), as of `now`, with the player's local
 * `today`. `unmetIn` gives, per session, the first names of people in that
 * story the player hasn't met (`unmetBySession`).
 */
export function soonCalendar(
  stored: readonly StoredPlan[],
  context: {
    month: string;
    today: string;
    now: Date;
    unmetIn: ReadonlyMap<string, readonly string[]>;
  }
): SoonCalendar {
  const shown = stored.flatMap((plan): CalendarPlan[] => {
    if (plan.status === 'declined') return [];
    const visible = withoutUnmet(plan, context.unmetIn.get(plan.sessionId) ?? []);
    if (!visible) return [];
    const past = plan.status === 'past' || plan.date < localDate(context.now, plan.timeZone);
    return [
      {
        ...visible,
        status: past ? 'past' : (plan.status as 'planned' | 'accepted'),
        faded: past && plan.storyEnded,
      },
    ];
  });

  const { first, last } = monthBounds(context.month);
  const byWhen = (a: CalendarPlan, b: CalendarPlan) =>
    a.date.localeCompare(b.date) ||
    (a.time ?? '99:99').localeCompare(b.time ?? '99:99') ||
    a.createdAt.getTime() - b.createdAt.getTime();

  return {
    plans: shown.filter((p) => p.date >= first && p.date <= last).sort(byWhen),
    comingUp: shown
      .filter((p) => p.status !== 'past')
      .sort(byWhen)
      .slice(0, MAX_LISTED),
    earlier: shown
      .filter((p) => p.status === 'past')
      .sort((a, b) => byWhen(b, a))
      .slice(0, MAX_LISTED),
  };
}

/**
 * Null when the plan's words name someone the player hasn't met. The people
 * on it are met by being on it, as a DM's sender is by their DM.
 */
function withoutUnmet(plan: StoredPlan, unmet: readonly string[]): StoredPlan | null {
  if (unmet.length === 0) return plan;
  const own = new Set(
    [plan.from, ...plan.people].flatMap((p) => (p ? [firstName(p.name).toLowerCase()] : []))
  );
  const hidden = unmet.filter((name) => !own.has(name.toLowerCase()));
  const words = [plan.title, plan.place, plan.note].filter((w): w is string => w !== null);
  if (words.some((text) => hidden.some((name) => names(text, name)))) return null;
  return plan;
}
