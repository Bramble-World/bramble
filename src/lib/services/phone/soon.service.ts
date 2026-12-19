import { storiesOnly, type Reading } from '../life/reading';
import { and, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '@/index';
import { persons, planPeople, plans, storylines, storylineSessions } from '@/db/schema/tables';
import { phoneAppsCovers } from '@/lib/phone/rollout';
import { localDate, monthOf } from '@/lib/phone/soon/dates';
import { soonCalendar, type SoonCalendar, type StoredPlan } from '@/lib/phone/soon/calendar';
import type { SurfacePerson } from '@/lib/surfaces';
import { failureCode } from '@/lib/life/shown';
import type { PublicUser } from '../users/users.types';
import { storedTimeZone } from '../users/time-zone';
import { unmetBySession } from './dms.service';

/**
 * soon, the phone's calendar (`GET /api/v1/me/phone/soon?month=YYYY-MM`), and
 * the desk's wall calendar, which reads the same: every plan the player's
 * stories have made, in every story. Read-only.
 *
 * - Only the player's own plans (`plans.user_id`, and their own playthroughs),
 *   so a story for two is only ever their own side, and a deleted story (or
 *   the account) takes its plans with it.
 * - Only people the player has met (`soonCalendar`, `unmetBySession`).
 * - A guest, or a player `PHONE_APPS` doesn't cover, has an empty calendar.
 */

/** Far above anyone's real count: the newest by date are read. */
const MAX_PLANS = 1000;

export type SoonMonth = SoonCalendar & {
  month: string;
  /** The player's local date now. */
  today: string;
  /** The zone the calendar is in: the player's, or null (UTC) when none was sent. */
  timeZone: string | null;
};

function hasPhone(user: PublicUser): boolean {
  return !user.isGuest && phoneAppsCovers(user.role === 'admin');
}

/**
 * The calendar for `month` (default: the player's current month). Marks
 * whatever's day has gone by as past first, each in its own zone, so a plan
 * becomes a past event once and stays one.
 */
export async function soonMonth(
  user: PublicUser,
  month: string | undefined,
  now: Date = new Date(),
  reading: Reading = {}
): Promise<SoonMonth> {
  // While the reader is living a life (the life game), on an app that plays
  // lives, the calendar is that life's: "today" is the date it is in the
  // life, only its plans are on it, and a plan is past by the life's date.
  // Nothing of the real calendar is read: no zone, no real day.
  const life = reading.lives === false || !hasPhone(user) ? null : await lifeNowDate(user.id);
  if (life) now = new Date(`${life.date}T12:00:00Z`);
  const timeZone = life || user.isGuest ? null : await storedTimeZone(user.id);
  const today = life ? life.date : localDate(now, timeZone ?? 'UTC');
  const shownMonth = month ?? monthOf(today);
  const empty = { month: shownMonth, today, timeZone, plans: [], comingUp: [], earlier: [] };
  if (!hasPhone(user)) return empty;

  const stored = (await readPlans(user.id, reading)).filter(
    // In a life: its own plans. Otherwise never a life's, whose dates are not
    // the real calendar's (a life that ended keeps its plans to itself).
    (plan) => (life ? plan.storylineId === life.storylineId : !plan.inLife)
  );
  if (stored.length === 0) return empty;
  await markPast(stored, now);
  const unmetIn = await unmetBySession(user.id, stored);
  return {
    month: shownMonth,
    today,
    timeZone,
    ...soonCalendar(stored, { month: shownMonth, today, now, unmetIn }),
  };
}

/**
 * A plan whose day has gone by in its own zone is past: stored so, once.
 * Worked out here rather than in SQL, so a zone this server's ICU knows and
 * Postgres's tzdata doesn't can never fail the read. A failure to store it is
 * logged; the calendar still shows it as past (`soonCalendar`).
 */
async function markPast(stored: StoredPlan[], now: Date): Promise<void> {
  const past = stored
    .filter(
      (p) =>
        (p.status === 'planned' || p.status === 'accepted') && p.date < localDate(now, p.timeZone)
    )
    .map((p) => p.id);
  if (past.length === 0) return;
  try {
    await db.update(plans).set({ status: 'past' }).where(inArray(plans.id, past));
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'soon_plans_failed', stage: 'past', as: failureCode(error) })
    );
  }
}

/** The life being lived and the date it is in it, or null. */
async function lifeNowDate(userId: string): Promise<{ storylineId: string; date: string } | null> {
  const [row] = await db
    .select({ storylineId: storylineSessions.storylineId, date: storylineSessions.lifeDate })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylineSessions.stage),
        isNull(storylineSessions.endedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(desc(storylineSessions.createdAt))
    .limit(1);
  return row?.date ? { storylineId: row.storylineId, date: row.date } : null;
}

async function readPlans(
  userId: string,
  reading: Reading = {}
): Promise<Array<StoredPlan & { inLife: boolean }>> {
  const rows = await db
    .select({
      id: plans.id,
      sessionId: plans.sessionId,
      storylineId: plans.storylineId,
      storyTitle: storylines.title,
      stage: storylineSessions.stage,
      endedAt: storylineSessions.endedAt,
      source: plans.source,
      status: plans.status,
      title: plans.title,
      place: plans.place,
      note: plans.note,
      date: plans.localDate,
      time: plans.localTime,
      timeZone: plans.timeZone,
      approximate: plans.approximate,
      fromPersonId: plans.fromPersonId,
      createdAt: plans.createdAt,
    })
    .from(plans)
    .innerJoin(
      storylineSessions,
      and(eq(storylineSessions.id, plans.sessionId), eq(storylineSessions.userId, userId))
    )
    .innerJoin(storylines, eq(storylines.id, plans.storylineId))
    .where(and(eq(plans.userId, userId), ne(plans.status, 'declined'), storiesOnly(reading)))
    .orderBy(desc(plans.localDate), desc(plans.createdAt))
    .limit(MAX_PLANS);
  if (rows.length === 0) return [];

  // Everyone on them, looked up among the player's own people only.
  const ids = rows.map((r) => r.id);
  const withPeople = await db
    .select({
      planId: planPeople.planId,
      id: persons.id,
      name: persons.name,
      isSelf: persons.isSelf,
    })
    .from(planPeople)
    .innerJoin(persons, and(eq(persons.id, planPeople.personId), eq(persons.userId, userId)))
    .where(inArray(planPeople.planId, ids));
  const people = new Map<string, SurfacePerson[]>();
  const byId = new Map<string, SurfacePerson>();
  for (const row of withPeople) {
    const person = { id: row.id, name: row.name, isSelf: row.isSelf };
    byId.set(person.id, person);
    if (person.isSelf) continue;
    people.set(row.planId, [...(people.get(row.planId) ?? []), person]);
  }
  // An inviter is always among a plan's people; one that's gone is gone from both.
  return rows.map((row) => {
    const from = row.fromPersonId ? (byId.get(row.fromPersonId) ?? null) : null;
    const others = (people.get(row.id) ?? []).filter((p) => p.id !== from?.id);
    return {
      id: row.id,
      sessionId: row.sessionId,
      storylineId: row.storylineId,
      storyTitle: row.storyTitle,
      storyEnded: row.endedAt !== null,
      inLife: row.stage !== null,
      source: row.source,
      status: row.status,
      title: row.title,
      place: row.place,
      note: row.note,
      date: row.date,
      time: row.time,
      timeZone: row.timeZone,
      approximate: row.approximate,
      from: from && !from.isSelf ? from : null,
      people: from && !from.isSelf ? [from, ...others] : others,
      createdAt: new Date(row.createdAt),
    };
  });
}
