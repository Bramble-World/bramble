import { eq } from 'drizzle-orm';
import { db } from '@/index';
import { storylines } from '@/db/schema/tables';
import { isLifeSession } from '@/lib/services/life/deal.service';
import { NotFoundError } from '@/lib/utils/errors';
import { clientPlaysLives } from './client-version';

/**
 * A life is only there for an app that plays lives (the life game).
 *
 * To any other client (an iPhone build below `MIN_IOS_BUILD_FOR_LIVES`, the
 * Mac app, a request that doesn't say what it is) a life's session and its
 * storyline do not exist: the standard 404, as for anything that isn't the
 * caller's. So an older app on the same account can never be sent a life's
 * beats as a story's, write one, or answer one. `/world`'s `current` leaves a
 * life out for them the same way (`currentPlaythrough`).
 *
 * One primary-key read, and only for a client that doesn't play lives.
 */
export async function assertSessionForClient(request: Request, sessionId: string): Promise<void> {
  if (clientPlaysLives(request)) return;
  if (await isLifeSession(sessionId)) throw new NotFoundError('Session', sessionId);
}

/** The same for a life's storyline: its detail, and starting or resuming a session on it. */
export async function assertStorylineForClient(
  request: Request,
  storylineId: string
): Promise<void> {
  if (clientPlaysLives(request)) return;
  const [row] = await db
    .select({ sheet: storylines.lifeSheet })
    .from(storylines)
    .where(eq(storylines.id, storylineId))
    .limit(1);
  if (row && row.sheet !== null) throw new NotFoundError('Storyline', storylineId);
}
