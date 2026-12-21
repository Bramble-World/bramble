import { assertSessionForClient } from '@/lib/api/life-gate';
import { z } from 'zod';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { parseBody, uuidParam } from '@/lib/api/params';
import { after } from 'next/server';
import { lifeEndView, stageBreakView, turnView } from '@/lib/api/views';
import { scheduleEnding } from '@/lib/api/session-response';
import { endedLifeOf, stageBreakFor } from '@/lib/services/life/ending.service';
import * as sessions from '@/lib/services/sessions/sessions.service';
import { NotFoundError, ValidationError } from '@/lib/utils/errors';
import {
  clientPlaysLives,
  clientShowsPhoneApps,
  readerTypesReplies,
} from '@/lib/api/client-version';
import { settleLifeAnswer } from '@/lib/services/generation/turns.service';
import { lifeResultOf, lifeTail, summariseFinishedStages } from '@/lib/services/life/play.service';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';

type Params = { params: Promise<{ sessionId: string }> };

/**
 * Exactly one of `choiceId` (a choice offered) or `text` (the reader's own
 * words, when the turn is `typable`). Checked by hand after the shape, so a
 * mistake is reported on the field it is about; zod's messages for these
 * never quote a value.
 */
const bodySchema = z.object({
  turnId: z.string().uuid(),
  choiceId: z.string().uuid().optional(),
  text: z.string().optional(),
});

/**
 * Records the reader's decision — the tap on screen 14.
 *
 * Fast and separate from generation on purpose. Nothing here calls a model: it
 * is one guarded UPDATE and a session touch, so the tap is acknowledged in
 * milliseconds and the client can fire `POST .../turn` immediately and animate
 * over the top of it. That overlap is the whole latency budget of the loop.
 *
 * `turnId` in the body is the concurrency token, not a convenience. Without it a
 * screen restored from the background can answer a turn the reader never saw —
 * the id says *which* decision this was, and the guarded update refuses if it is
 * no longer the open one.
 *
 * Retrying is safe: `answerTurn` reconciles a repeat of the same choice into a
 * 200 rather than a 409, so a lost response cannot strand a client on an
 * operation that actually succeeded. A *different* choice is still a real 409.
 *
 * `text` instead of `choiceId` answers in the reader's own words (typed
 * replies, `answerTypedTurn`): the one answer that waits on a call, to
 * OpenAI's moderation (well under 3 s), and still no model call. The same
 * words again are reconciled the same way.
 */
export const POST = withUser(async (user, request, { params }: Params) => {
  const sessionId = uuidParam((await params).sessionId, 'sessionId');
  // A life is not there for an app that doesn't play lives (life-gate.ts).
  await assertSessionForClient(request, sessionId);
  const body = await parseBody(request, bodySchema);

  // Proves the session is this reader's before the turn id is used for
  // anything. `answerTurn` is itself userId-scoped, but the session in the URL
  // and the turn in the body are two separate claims and both have to hold.
  const session = await sessions.getSession(user.id, sessionId);
  const client = {
    phoneApps: clientShowsPhoneApps(request),
    typing: readerTypesReplies(user, request),
    lives: clientPlaysLives(request),
  };

  /**
   * In a life (the life game), for an app that plays lives: what the choice
   * came to, settled now so it can be shown in place of the choices. The one
   * answer that waits on a model call (`settleLifeAnswer`, at most 20 s);
   * `result` is null when it couldn't be written in time, and the next beat
   * settles it and carries it. A story's answer is exactly what it was.
   *
   * Two more keys, each only when it applies (unit B3): `stageBreak` when the
   * answer was its stage's turning point, and `lifeEnd` when it ended the life.
   */
  const answered = async (turn: TurnWithChoices) => {
    const view = { turn: turnView(turn, undefined, client) };
    if (!client.lives || turn.age === null || turn.age === undefined) return json(view);
    await settleLifeAnswer(user.id, turn.id);
    const [result, tail] = await Promise.all([lifeResultOf(turn.id), lifeTail(sessionId)]);
    // The answer ended the life: its page is written after the response, as a
    // story's is, and the app is told how it ended now.
    if (tail?.ended) {
      scheduleEnding(user.id, sessionId, 'turn');
      const ended = await endedLifeOf(user.id, sessionId);
      return json({ ...view, result, lifeEnd: ended ? lifeEndView(ended) : null });
    }
    // The answer was the stage's turning point: the break, and the stage's
    // summary written after the response, while they read the recap.
    if (tail?.atBreak) {
      after(() => summariseFinishedStages(user.id, sessionId).catch(() => {}));
      const stageBreak = await stageBreakFor(user.id, sessionId);
      return json({
        ...view,
        result,
        stageBreak: stageBreak ? stageBreakView(stageBreak) : null,
      });
    }
    return json({ ...view, result });
  };

  if ((body.choiceId === undefined) === (body.text === undefined)) {
    const why = 'send exactly one of choiceId or text';
    throw new ValidationError('That request body is not in the expected shape', {
      choiceId: why,
      text: why,
    });
  }

  // The reader's own words: checked by moderation before anything is written
  // (see `answerTypedTurn`). Never logged, here or anywhere after.
  if (body.text !== undefined) {
    const typed = await sessions.answerTypedTurn(
      user.id,
      session.id,
      body.turnId,
      body.text,
      client
    );
    return answered(typed);
  }

  const turn = await sessions.answerTurn(user.id, body.turnId, body.choiceId!);

  // A turn that is real and the reader's, but in a different session than the
  // URL named. Same answer as "no such turn": the client's model of where it is
  // is wrong either way, and naming the discrepancy would confirm the other
  // session exists.
  if (turn.sessionId !== session.id) throw new NotFoundError('Turn', body.turnId);

  return answered(turn);
});
