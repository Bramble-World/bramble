import { firstStoryGatesHold } from '@/lib/services/generation/story-phase';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/index';
import { plans as plansTable, users } from '@/db/schema/tables';
import { phoneAppsCovers } from '@/lib/phone/rollout';
import type { StorylineContext } from '@/lib/services/generation/generation.types';
import type { ConsequencePlan } from '@/lib/ai/prompts/consequence.prompt';
import { failureCode } from '@/lib/life/shown';
import { insertPlan, linkTickets, plansFromConsequence } from './plans';

/**
 * soon's half of the consequence step: whether a decision may make plans, and
 * storing the plans it made.
 *
 * Plans are asked for only with life state (the life consequence prompt is
 * what grows a `plans` part), for a player `PHONE_APPS` covers, with an
 * account, outside the first story. The asking app's build isn't known here
 * (the step runs after the beat, with no request of its own): a plan made for
 * a player whose app can't show the calendar is simply kept until one can.
 */
export type PlanGate = {
  /** The player's stored zone, or null (plans are then dated in UTC, approximate). */
  timeZone: string | null;
};

/** Whether this decision may make plans, and in which zone; null when not. Never throws. */
export async function consequencePlanGate(
  userId: string,
  storyline: StorylineContext,
  /** The decided beat's episode in an episodic playthrough, null otherwise. */
  episode: number | null = null
): Promise<PlanGate | null> {
  // Not in the first story, except past a first season's episode 1.
  if (firstStoryGatesHold(storyline.storyline, episode)) return null;
  try {
    const [user] = await db
      .select({ role: users.role, isGuest: users.isGuest, timeZone: users.timeZone })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user || user.isGuest || !phoneAppsCovers(user.role === 'admin')) return null;
    return { timeZone: user.timeZone };
  } catch (error) {
    logPlanFailure('gate', error);
    return null;
  }
}

/**
 * Stores what a decision's plans come to (`plansFromConsequence`), in a
 * transaction of their own after the story's consequences have committed, by
 * the caller that won the claim. With only people the player had met by the
 * decision (`playheadOrder`: who took part in a beat up to there), dated
 * against when they answered. A failure is logged and dropped: a plan can
 * never cost the story its consequences.
 */
export async function recordConsequencePlans(input: {
  userId: string;
  storylineId: string;
  sessionId: string;
  turnId: string;
  storyline: StorylineContext;
  playheadOrder: number;
  answeredAt: Date;
  gate: PlanGate;
  written: ConsequencePlan[];
  /** Reads a model's handle back as a character id. */
  character: (handle: string | null | undefined) => string | undefined;
}): Promise<number> {
  if (input.written.length === 0) return 0;
  try {
    const met = new Set(
      input.storyline.timeline
        .filter((beat) => beat.narrativeOrder <= input.playheadOrder)
        .flatMap((beat) => beat.participantCharacterIds)
    );
    const plans = plansFromConsequence(
      input.written.map((plan) => ({
        ...plan,
        peopleCharacterIds: plan.peopleCharacterIds.flatMap((id) => input.character(id) ?? []),
      })),
      {
        cast: input.storyline.characters,
        met,
        answeredAt: input.answeredAt,
        timeZone: input.gate.timeZone,
      }
    );
    if (plans.length === 0) return 0;
    let added = 0;
    await db.transaction(async (tx) => {
      for (const plan of plans) {
        // The same plan said again on a later decision is the one already there.
        const [already] = await tx
          .select({ id: plansTable.id })
          .from(plansTable)
          .where(
            and(
              eq(plansTable.sessionId, input.sessionId),
              eq(plansTable.localDate, plan.date),
              sql`lower(${plansTable.title}) = ${plan.title.toLowerCase()}`
            )
          )
          .limit(1);
        if (already) continue;
        const id = await insertPlan(
          tx,
          {
            userId: input.userId,
            storylineId: input.storylineId,
            sessionId: input.sessionId,
            turnId: input.turnId,
            source: 'consequence',
            status: 'planned',
            note: null,
            fromPersonId: null,
            ...plan,
          },
          { linkTickets: false }
        );
        if (id) added += 1;
      }
      // A ticket in tab bought on this beat, or before, is linked to the plan
      // it's for, once every plan this decision made is in.
      if (added > 0) await linkTickets(tx, input.userId, input.sessionId);
    });
    return added;
  } catch (error) {
    logPlanFailure('record', error);
    return 0;
  }
}

/** Ids and codes only: an error can echo the plan, which holds the story. */
function logPlanFailure(stage: 'gate' | 'record', error: unknown): void {
  console.warn(JSON.stringify({ event: 'soon_plans_failed', stage, as: failureCode(error) }));
}
