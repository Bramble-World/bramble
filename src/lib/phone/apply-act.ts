import type { Executor } from '@/lib/services/executor';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';
import type { ResolvedSurface } from '@/lib/surfaces/surfaces.types';
import { failureCode } from '@/lib/life/shown';
import type { ChoiceAct } from './acts';
import type { SoonActType } from './soon/acts';
import * as soon from './soon/answer';

/**
 * What picking a choice with an act writes, inside the answer's own
 * transaction (`answerTurn`), so a phone app can never disagree with the
 * story: the answer and what it did commit together.
 *
 * Only for an app whose act writes something: soon's calendar
 * (`calendar_accept` puts the invite on it). tab needs none: its history
 * reads the picked choice's act back (`tab/ledger.ts`).
 *
 * Applied whichever app answered: an older app shows the choice as its label
 * and reply only, but in the story the reader still said yes.
 */
export type ActContext = {
  userId: string;
  /** The answered turn, its surfaces resolved and its acts read (`readAct`). */
  turn: TurnWithChoices;
  /** The storyline the turn's playthrough is of. */
  storylineId: string;
  act: ChoiceAct;
  /** The surface the act is on: `turn.surfaces[act.surface]`. */
  surface: ResolvedSurface;
};

type Handler = (tx: Executor, context: ActContext) => Promise<void>;

const HANDLERS: Record<SoonActType, Handler> = {
  calendar_accept: (tx, context) => soon.answerInvite(tx, context, 'accepted'),
  calendar_decline: (tx, context) => soon.answerInvite(tx, context, 'declined'),
};

/** Whether picking this act writes anything (`HANDLERS`), so the caller can skip a read. */
export function writesOnAnswer(act: ChoiceAct | null | undefined): act is ChoiceAct {
  return act !== null && act !== undefined && act.type in HANDLERS;
}

/**
 * Applies the act on the choice just picked, in a savepoint of the answer's
 * transaction: it commits with the answer, but a failure in it costs only the
 * act, never the answer (which would otherwise fail the same way on every
 * retry). Logged, type and code only. Returns the type applied, or null.
 */
export async function applyChoiceAct(
  tx: Executor,
  userId: string,
  turn: TurnWithChoices,
  storylineId: string,
  choiceId: string
): Promise<ChoiceAct['type'] | null> {
  const act = turn.choices.find((c) => c.id === choiceId)?.act;
  if (!writesOnAnswer(act)) return null;
  const handler = HANDLERS[act.type as SoonActType];
  const surface = turn.surfaces[act.surface];
  if (!surface) return null;
  try {
    await tx.transaction(async (savepoint) =>
      handler(savepoint, { userId, turn, storylineId, act, surface })
    );
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'choice_act_failed', type: act.type, as: failureCode(error) })
    );
    return null;
  }
  return act.type;
}
