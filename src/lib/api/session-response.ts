import { after } from 'next/server';
import { sessionView, type ClientSurfaces, type SessionView } from '@/lib/api/views';
import type { PublicUser } from '@/lib/services/users/users.types';
import { rememberedFor } from '@/lib/services/life/on-screen.service';
import * as sessions from '@/lib/services/sessions/sessions.service';
import { breakOfferFor, nextStoryAndStatus, nextStoryFor } from '@/lib/services/pool/next.service';
import { endedLifeOf, stageBreakFor } from '@/lib/services/life/ending.service';
import { lifeTail } from '@/lib/services/life/play.service';
import {
  endingRecord,
  endingStatus,
  mayAttemptEnding,
  writeEnding,
  type EndingTrigger,
} from '@/lib/services/endings/ending.service';

/**
 * A session as every route returns it: the snapshot, and the next story once it
 * has ended. One place, so the resume probe, starting a story and starting the
 * next one cannot disagree about what a session looks like.
 *
 * An ended session still owed its ending gets another attempt at it here,
 * after the response: the app reads the session while it waits for the page,
 * and never calls `POST .../turn` again. The claim inside `writeEnding` keeps
 * the app's every-2 s reads (on any pod) to one model call between them.
 *
 * `client` is what the requesting app can show (`ClientSurfaces`); absent, it
 * is sent what an app without phone apps can show.
 */
export async function sessionResponse(
  user: PublicUser,
  sessionId: string,
  client?: ClientSurfaces
): Promise<SessionView> {
  const userId = user.id;
  const snapshot = await sessions.sessionSnapshot(userId, sessionId);
  const ended = snapshot.state === 'ended';
  // The season swap: their own story offered at an episode break, only to an
  // app that shows it. Read only where a break could be.
  const mayOfferAtBreak =
    client?.seasonSwap === true && snapshot.state === 'awaiting_turn' && !snapshot.turn;
  // A life (the life game): no next story is ever chosen for it, and an app
  // that plays lives is sent its stage break and how it ended.
  const tail = await lifeTail(sessionId);
  const isLife = tail !== null;
  const showsLife = isLife && client?.lives === true;
  const [offered, record, remembered, breakOffer, stageBreak, endedLife] = await Promise.all([
    ended && !isLife ? nextStoryAndStatus(userId, sessionId) : null,
    ended ? endingRecord(sessionId) : null,
    // Who will remember an earlier decision, for the beat on screen. Never throws.
    snapshot.turn ? rememberedFor(user, sessionId, snapshot.turn.id) : undefined,
    mayOfferAtBreak && !isLife ? breakOfferFor(userId, sessionId) : undefined,
    showsLife && tail.atBreak ? stageBreakFor(userId, sessionId) : null,
    showsLife && ended ? endedLifeOf(userId, sessionId) : null,
  ]);

  if (record && mayAttemptEnding(record)) scheduleEnding(userId, sessionId, 'read');

  return sessionView({
    id: snapshot.session.id,
    storylineId: snapshot.session.storylineId,
    state: snapshot.state,
    turnsAnswered: snapshot.turnsAnswered,
    turn: snapshot.turn,
    history: snapshot.history,
    endedAt: snapshot.session.endedAt,
    next: offered?.next ?? null,
    // An ended life offers no next story: the next life is dealt (`/life/deal`).
    nextStatus: offered?.nextStatus ?? (ended && isLife ? 'none' : null),
    ending: record?.ending ?? null,
    endingStatus: record ? endingStatus(record) : null,
    replyDueAt: snapshot.session.replyDueAt,
    replyDueKind: snapshot.session.replyDueKind,
    resumedAt: snapshot.session.resumedAt,
    breakOffer,
    remembered,
    ...(showsLife ? { life: { stageBreak, ended: endedLife } } : {}),
    client,
  });
}

/**
 * Writes the session's ending after the response is sent, so nothing waits on
 * it. A no-op once written or while another attempt holds it; a failure is
 * logged by `writeEnding` and tried again by a later read or the ending sweep.
 */
export function scheduleEnding(userId: string, sessionId: string, trigger: EndingTrigger): void {
  after(() => writeEnding(userId, sessionId, { trigger }).catch(() => {}));
}

/**
 * Chooses the next story as soon as a story ends, after the response, so a
 * recast with the reader's own people (`enqueueRecast`) starts on the worker
 * while they read their ending rather than on their first read of it. A no-op
 * when it has been chosen already; a failure only means the first read chooses.
 */
export function scheduleNextStory(userId: string, sessionId: string): void {
  after(() =>
    // A life is refused inside (`offer`): its next life is dealt, never chosen.
    nextStoryFor(userId, sessionId).then(
      () => undefined,
      () => undefined
    )
  );
}
