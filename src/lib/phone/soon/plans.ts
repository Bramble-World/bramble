import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { failureCode } from '@/lib/life/shown';
import { planPeople, plans, storyTurns, turnSurfaces } from '@/db/schema/tables';
import type { NewTurnSurface } from '@/lib/surfaces';
import { BANK_TYPE, bankPayloadSchema } from '@/lib/surfaces/bank.surface';
import { isTicket, planForTicket, type TicketPlan } from '../tab/tickets';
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
export async function insertPlan(
  tx: Executor,
  plan: NewPlan,
  options: { linkTickets?: boolean } = {}
): Promise<string | null> {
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
  // A ticket in tab already bought for it is linked to it now; a caller
  // storing several at once links once they're all in.
  if (plan.status !== 'declined' && options.linkTickets !== false) {
    await linkTickets(tx, plan.userId, plan.sessionId);
  }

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

// ── Tickets in tab ───────────────────────────────────────────────────────────

/**
 * The plans in a playthrough a ticket may be for: the player's own, and only
 * ones the calendar lists (never an invite they said no to).
 */
async function ticketPlans(tx: Executor, userId: string, sessionId: string): Promise<TicketPlan[]> {
  const rows = await tx
    .select({
      id: plans.id,
      title: plans.title,
      place: plans.place,
      date: plans.localDate,
      timeZone: plans.timeZone,
      turnId: plans.turnId,
    })
    .from(plans)
    .where(
      and(eq(plans.userId, userId), eq(plans.sessionId, sessionId), ne(plans.status, 'declined'))
    );
  return rows;
}

/**
 * Links each of the playthrough's tickets not yet linked to the plan it's for
 * (`planForTicket`, among every plan in the playthrough), once a plan is
 * stored: one made by the decision on a ticket's beat, or an invite accepted
 * after the tickets were bought. In the plans' own transaction.
 */
export async function linkTickets(tx: Executor, userId: string, sessionId: string): Promise<void> {
  // In a savepoint of its own: a link is a nicety, and a failure here must
  // never cost the answer or the plans it's stored with. Ids and codes only.
  try {
    await tx.transaction((inner) => linkTicketsNow(inner, userId, sessionId));
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'tab_ticket_link_failed', sessionId, as: failureCode(error) })
    );
  }
}

async function linkTicketsNow(tx: Executor, userId: string, sessionId: string): Promise<void> {
  const rows = await tx
    .select({
      id: turnSurfaces.id,
      payload: turnSurfaces.payload,
      turnId: storyTurns.id,
      writtenAt: storyTurns.createdAt,
    })
    .from(turnSurfaces)
    .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
    // Never a beat set aside (pauses.ts, reach-out.ts): it's in no history
    // and tab never shows it, so its ticket is nobody's to link.
    .where(
      and(
        eq(storyTurns.sessionId, sessionId),
        isNull(storyTurns.setAsideAt),
        eq(turnSurfaces.type, BANK_TYPE)
      )
    )
    // In one order, so two transactions linking at once never deadlock.
    .orderBy(asc(turnSurfaces.id));
  const tickets = rows.flatMap((row) => {
    const parsed = bankPayloadSchema.safeParse(row.payload);
    return parsed.success && isTicket(parsed.data) && parsed.data.planId === null
      ? [{ row, payload: parsed.data }]
      : [];
  });
  if (tickets.length === 0) return;
  const candidates = await ticketPlans(tx, userId, sessionId);
  for (const { row, payload } of tickets) {
    const ticket = { ...payload, turnId: row.turnId, writtenAt: new Date(row.writtenAt) };
    const planId = planForTicket(ticket, candidates);
    if (!planId) continue;
    await tx
      .update(turnSurfaces)
      .set({
        payload: sql`jsonb_set(${turnSurfaces.payload}, '{planId}', to_jsonb(${planId}::text))`,
      })
      // Only while still unlinked: a link another transaction made first stands.
      .where(and(eq(turnSurfaces.id, row.id), sql`${turnSurfaces.payload}->>'planId' IS NULL`));
  }
}

/**
 * A beat's surfaces about to be stored, each ticket among them linked to the
 * plan already in the playthrough it's for (`planForTicket`), if there's one.
 * Reads the plans only when the beat has a ticket.
 */
export async function withTicketPlans(
  tx: Executor,
  userId: string,
  sessionId: string,
  surfaces: NewTurnSurface[],
  writtenAt: Date
): Promise<NewTurnSurface[]> {
  const tickets = surfaces.map((surface) => {
    if (surface.type !== BANK_TYPE) return null;
    const parsed = bankPayloadSchema.safeParse(surface.payload);
    return parsed.success && isTicket(parsed.data) && parsed.data.planId === null
      ? parsed.data
      : null;
  });
  if (!tickets.some(Boolean)) return surfaces;
  const candidates = await ticketPlans(tx, userId, sessionId);
  if (candidates.length === 0) return surfaces;
  return surfaces.map((surface, i) => {
    const payload = tickets[i];
    if (!payload) return surface;
    // Not yet stored: no beat of its own for a plan to have been made on.
    const planId = planForTicket({ ...payload, turnId: '', writtenAt }, candidates);
    return planId ? { ...surface, payload: { ...payload, planId } } : surface;
  });
}
