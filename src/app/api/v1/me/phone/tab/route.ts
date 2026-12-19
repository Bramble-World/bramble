import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { phoneTabView } from '@/lib/api/views';
import { tabHistory } from '@/lib/services/phone/tab.service';

/**
 * tab, the phone's bank: the reader's balance, then every transaction in any
 * story, newest first, each with what its detail screen shows.
 *
 * Free and read-only, like every phone app: money only moves in a beat (its
 * surface, or a choice that pays a request), never from here. `balance` is
 * null and `activity` empty for a guest and for a reader `PHONE_APPS` doesn't
 * cover.
 */
export const GET = withUser(async (user, request) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };
  return json(phoneTabView(await tabHistory(user, reading)));
});
