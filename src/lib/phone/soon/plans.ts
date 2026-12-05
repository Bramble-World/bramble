import { planPeople, plans } from '@/db/schema/tables';
import type { Executor } from '@/lib/services/executor';
import { track } from '@/lib/analytics/analytics';
import { PLAN_DAYS, WEEKDAYS, resolveWhen, startsAt, type PlanWhen } from './dates';

/**
 * Writing soon's plans: one function for both ways a plan is made, so a plan
 * from an invite and one from a decision are stored and counted alike.
 *
 * Analytics are counts and kinds only (`plan_added`: where it came from, its
 * status, whether it has a time, whether its date is approximate, how many
 * people): never the title, the place, a name or the date.
 */

export type PlanSource = 'consequence' | 'invite';
export type PlanStatus = 'planned' | 'accepted' | 'declined' | 'past';

export type NewPlan = {
  userId: string;
  storylineId: string;
  sessionId: string;
  turnId: string;
  source: PlanSource;
  status: Exclude<PlanStatus, 'past'>;
  title: string;
  place: string | null;
  note: string | null;
  fromPersonId: string | null;
  date: string;
  time: string | null;
  timeZone: string;
  approximate: boolean;
  /** Everyone it's with (an invite's sender first), never the player; deduplicated here. */
  personIds: string[];
};

/**
 * Stores a plan and who it's with. An invite's answer is stored once
 * (`idx_plans_invite_turn`): a second write is a no-op and returns null.
 */
export async function insertPlan(tx: Executor, plan: NewPlan): Promise<string | null> {
  const [written] = await tx
    .insert(plans)
    .values({
      userId: plan.userId,
      storylineId: plan.storylineId,
      sessionId: plan.sessionId,
      turnId: plan.turnId,
      source: plan.source,
      status: plan.status,
      title: plan.title,
      place: plan.place,
      note: plan.note,
      fromPersonId: plan.fromPersonId,
      localDate: plan.date,
      localTime: plan.time,
      timeZone: plan.timeZone,
      approximate: plan.approximate,
      startsAt: startsAt(plan.date, plan.time, plan.timeZone),
    })
    .onConflictDoNothing()
    .returning({ id: plans.id });
  if (!written) return null;

  const people = [...new Set(plan.personIds)];
  if (people.length) {
    await tx
      .insert(planPeople)
      .values(people.map((personId) => ({ planId: written.id, personId })));
  }
  await track(plan.userId, {
    name: 'plan_added',
    properties: {
      source: plan.source,
      status: plan.status,
      has_time: plan.time !== null,
      approximate: plan.approximate,
      people: people.length,
    },
  });
  return written.id;
}

/** The most plans one decision may make. */
export const MAX_PLANS_PER_DECISION = 2;
const MAX_TITLE = 60;
const MAX_PLACE = 60;

/** A plan as the consequence step writes it, ids already read back from handles. */
export type ModelPlan = {
  title: string;
  day: string;
  weekday: string | null;
  inDays: number | null;
  month: number | null;
  dayOfMonth: number | null;
  time: string | null;
  place: string | null;
  /** Character ids (resolved from the model's handles), unknown ones already dropped. */
  peopleCharacterIds: string[];
};

/** A cast member as the consequence step knows them. */
export type PlanCastMember = { id: string; personId: string; isSelf: boolean };

/**
 * What a decision's plans come to, ready to store: dated in the player's zone
 * against when they answered (`resolveWhen`, never the model's arithmetic),
 * with only people the player had met by then (`met`, character ids), never
 * the player. A plan without a title or a date that resolves is dropped; at
 * most `MAX_PLANS_PER_DECISION`, and one per title and date.
 */
export function plansFromConsequence(
  written: readonly ModelPlan[],
  context: {
    cast: readonly PlanCastMember[];
    met: ReadonlySet<string>;
    answeredAt: Date;
    timeZone: string | null;
  }
): Array<
  Pick<NewPlan, 'title' | 'place' | 'date' | 'time' | 'timeZone' | 'approximate' | 'personIds'>
> {
  const byId = new Map(context.cast.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const out: ReturnType<typeof plansFromConsequence> = [];
  for (const plan of written) {
    if (out.length >= MAX_PLANS_PER_DECISION) break;
    const title = plan.title.trim();
    if (!title || title.length > MAX_TITLE) continue;
    if (!(PLAN_DAYS as readonly string[]).includes(plan.day)) continue;
    const when: PlanWhen = {
      day: plan.day as PlanWhen['day'],
      weekday: (WEEKDAYS as readonly string[]).includes(plan.weekday ?? '')
        ? (plan.weekday as PlanWhen['weekday'])
        : null,
      inDays: plan.inDays,
      month: plan.month,
      dayOfMonth: plan.dayOfMonth,
      time: plan.time,
    };
    const resolved = resolveWhen(when, context.answeredAt, context.timeZone);
    if (!resolved) continue;
    const key = `${title.toLowerCase()}|${resolved.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const personIds = plan.peopleCharacterIds.flatMap((id) => {
      const member = byId.get(id);
      return member && !member.isSelf && context.met.has(member.id) ? [member.personId] : [];
    });
    const place = plan.place?.trim() || null;
    out.push({
      title,
      place: place && place.length <= MAX_PLACE ? place : null,
      date: resolved.date,
      time: resolved.time,
      timeZone: resolved.timeZone,
      approximate: resolved.approximate,
      personIds: [...new Set(personIds)],
    });
  }
  return out;
}
