import { z } from 'zod';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { parseBody } from '@/lib/api/params';
import { sessionResponse } from '@/lib/api/session-response';
import {
  assertClientPlaysLives,
  clientShowsPhoneApps,
  clientShowsSeasonSwap,
  readerTypesReplies,
} from '@/lib/api/client-version';
import { dealtLifeView } from '@/lib/api/views';
import { lifeOf, startLife } from '@/lib/services/life/deal.service';
import { requestTimeZone, storedTimeZone } from '@/lib/services/users/time-zone';
import { InternalServerError } from '@/lib/utils/errors';

const bodySchema = z.object({
  /**
   * The deal to start, from `POST /api/v1/life/deal`: named, so the life that
   * starts is the one the player was looking at.
   */
  dealId: z.string().uuid(),
});

/**
 * Starts the dealt life (the life game): its storyline, its one session, its
 * cast and its four bars. Returns the session as starting a playthrough does
 * (`session`, the same `SessionView`), and `life`: the sheet, the character's
 * age and stage, the date in the life and the bars.
 *
 * **201** when the life starts; **200** with the same life when this deal was
 * already started (a lost response is retried safely). 409 `LIFE_IN_PROGRESS`
 * when the player is living another life; 404 for a deal that isn't theirs,
 * or for an app that doesn't play lives. Free, and open to a guest.
 *
 * The life starts on today's date where the player is (`X-Bramble-Timezone`,
 * else the account's stored zone, else UTC).
 */
export const POST = withUser(async (user, request) => {
  assertClientPlaysLives(request);
  const { dealId } = await parseBody(request, bodySchema);

  const timeZone = requestTimeZone(request) ?? (await storedTimeZone(user.id));
  const started = await startLife(user, dealId, { timeZone });

  const life = await lifeOf(user.id, started.sessionId);
  if (!life) throw new InternalServerError('The life that was just started cannot be read');

  return json(
    {
      session: await sessionResponse(user, started.sessionId, {
        phoneApps: clientShowsPhoneApps(request),
        seasonSwap: clientShowsSeasonSwap(request),
        typing: readerTypesReplies(user, request),
      }),
      life: dealtLifeView(life),
    },
    { status: started.created ? 201 : 200 }
  );
});
