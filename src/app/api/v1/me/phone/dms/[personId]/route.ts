import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { phoneDmThreadView, withDeadThread } from '@/lib/api/views';
import { castDeathsFor } from '@/lib/services/life/deaths.service';
import { dmThread } from '@/lib/services/phone/dms.service';

type Params = { params: Promise<{ personId: string }> };

/**
 * One person's DM thread across every story: their messages and the replies
 * the reader sent, oldest first. 404 for someone who isn't the reader's, has
 * never DMed them, or when the reader has no phone history (a guest, or not
 * covered by `PHONE_APPS`).
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };

  const personId = uuidParam((await params).personId, 'personId');
  const [{ thread, truncated }, deaths] = await Promise.all([
    dmThread(user, personId, reading),
    // Someone who has died in a life: their thread stays, read only.
    castDeathsFor(user.id, reading),
  ]);
  return json({ thread: withDeadThread(phoneDmThreadView(thread, truncated), deaths) });
});
