import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { scheduleEnding } from '@/lib/api/session-response';
import { lifeEndView, lifeEndingView } from '@/lib/api/views';
import {
  endingRecord,
  endingStatus,
  mayAttemptEnding,
} from '@/lib/services/endings/ending.service';
import { endedLifeOf } from '@/lib/services/life/ending.service';
import { NotFoundError } from '@/lib/utils/errors';

type Params = { params: Promise<{ sessionId: string }> };

/**
 * One finished life's ending (the life game, unit B3): what a row of
 * `GET /api/v1/me/life`'s `pastLives` opens. A light read: how it ended, the
 * page once written, and where the page stands (`endingStatus`). No history,
 * no beats.
 *
 * 404 for a life that isn't the caller's, one still going, a story's session,
 * and for an app that doesn't play lives. A page still owed gets another
 * attempt after the response, as a read of the session gives it.
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  const sessionId = uuidParam((await params).sessionId, 'sessionId');
  const life = clientPlaysLives(request) ? await endedLifeOf(user.id, sessionId) : null;
  if (!life) throw new NotFoundError('Life', sessionId);

  const record = await endingRecord(sessionId);
  if (mayAttemptEnding(record)) scheduleEnding(user.id, sessionId, 'read');
  return json({
    sessionId,
    lifeEnd: lifeEndView(life),
    lifeEnding: lifeEndingView(life),
    endingStatus: endingStatus(record),
  });
});
