import { assertSessionForClient } from '@/lib/api/life-gate';
import { db } from '@/index';
import { withUser } from '@/lib/api/with-user';
import { dropMorningTextNotDue, markSeen } from '@/lib/services/sessions/sessions.writer';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { sessionResponse } from '@/lib/api/session-response';
import { readerEnergy } from '@/lib/api/energy';
import {
  clientShowsPhoneApps,
  clientShowsSeasonSwap,
  readerTypesReplies,
  clientPlaysLives,
} from '@/lib/api/client-version';

type Params = { params: Promise<{ sessionId: string }> };

/**
 * Where a playthrough is — the resume probe.
 *
 * Free and instant: no model call, so a client can ask on every launch instead
 * of reconstructing state from whatever it managed to persist before it died.
 *
 * Four states, one remedy each. `awaiting_answer` carries the turn and renders
 * immediately; `awaiting_turn` means call `POST .../turn`; `blocked` means the
 * storyline is not playable; `ended` carries the ending as the turn and, in
 * `next`, the story to go on to (`POST .../next`). There is deliberately no state
 * for "answered but consequences not yet written" — the remedy is the same call,
 * and every state named here is a branch a shipped binary carries forever.
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  const sessionId = uuidParam((await params).sessionId, 'sessionId');
  // A life is not there for an app that doesn't play lives (life-gate.ts).
  await assertSessionForClient(request, sessionId);
  // Read now: a due reply won't set aside a beat they're reading (pauses.ts).
  await markSeen(db, user.id, sessionId);
  // Back before their morning text was due: dropped (morning-text.ts), as `/turn` does.
  await dropMorningTextNotDue(db, user.id, sessionId);

  return json({
    // Null for a guest, who has beats rather than energy. See readerEnergy.
    energy: await readerEnergy(user),
    session: await sessionResponse(user, sessionId, {
      phoneApps: clientShowsPhoneApps(request),
      seasonSwap: clientShowsSeasonSwap(request),
      typing: readerTypesReplies(user, request),
      lives: clientPlaysLives(request),
    }),
  });
});
