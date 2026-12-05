import type { Executor } from '@/lib/services/executor';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';
import type { ResolvedSurface } from '@/lib/surfaces/surfaces.types';
import { readAct, type ActType, type ChoiceAct } from './act-types';
import * as soon from './soon/acts';
import { failureCode } from '@/lib/life/shown';

/**
 * Applies the act on the choice the reader just picked, inside the answer's
 * own transaction (`answerTurn`), so a phone app can never disagree with the
 * story: the answer and what it did commit together, or neither does.
 *
 * Applied whichever app answered: an older app shows the choice as its label
 * and reply only, but in the story the reader still said yes. An act this
 * build can't read, or whose surface is gone, does nothing.
 *
 * One handler per act type (`HANDLERS`); each phone app keeps its own in
 * `src/lib/phone/<app>/acts.ts`.
 */
export type ActContext = {
  userId: string;
  /** The answered turn, its surfaces resolved. */
  turn: TurnWithChoices;
  /** The storyline the turn's playthrough is of. */
  storylineId: string;
  act: ChoiceAct;
  /** The surface the act is on: `turn.surfaces[act.surface]`, of the act's kind. */
  surface: ResolvedSurface;
};

type Handler = (tx: Executor, context: ActContext) => Promise<void>;

const HANDLERS: Record<ActType, Handler> = {
  calendar_accept: (tx, context) => soon.answerInvite(tx, context, 'accepted'),
  calendar_decline: (tx, context) => soon.answerInvite(tx, context, 'declined'),
};

/** What the act on `choiceId` did, if anything: its type, for analytics and tests. */
export async function applyChoiceAct(
  tx: Executor,
  userId: string,
  turn: TurnWithChoices,
  storylineId: string,
  choiceId: string
): Promise<ActType | null> {
  const choice = turn.choices.find((c) => c.id === choiceId);
  const act = readAct(choice?.act ?? null, turn.surfaces);
  if (!act) return null;
  const handler = HANDLERS[act.type as ActType];
  if (!handler) return null;
  // In a savepoint of the answer's transaction: the act commits with the
  // answer, but a failure in it costs only the act, never the answer (which
  // would otherwise fail the same way on every retry). Logged, codes only.
  try {
    await tx.transaction(async (savepoint) =>
      handler(savepoint, { userId, turn, storylineId, act, surface: turn.surfaces[act.surface] })
    );
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'choice_act_failed', type: act.type, as: failureCode(error) })
    );
    return null;
  }
  return act.type as ActType;
}
