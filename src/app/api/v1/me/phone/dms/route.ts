import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { phoneDmThreadSummaryView, withDeadThread } from '@/lib/api/views';
import { castDeathsFor } from '@/lib/services/life/deaths.service';
import { dmThreadList } from '@/lib/services/phone/dms.service';

/**
 * The DM app's inbox: one row per person who has DMed the reader, in any
 * story, newest first, with the last message and whether it's unread.
 *
 * The phone's apps each live under `/api/v1/me/phone/<app>`: `dms` now, `bank`
 * and `calendar` next. Free and read-only: browsing the phone never costs
 * battery. Empty for a guest and for a reader `PHONE_APPS` doesn't cover.
 */
export const GET = withUser(async (user, request) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };
  const [threads, deaths] = await Promise.all([
    dmThreadList(user, reading),
    // Someone who has died in a life: their thread stays, read only.
    castDeathsFor(user.id, reading),
  ]);
  return json({
    threads: threads.map((thread) => withDeadThread(phoneDmThreadSummaryView(thread), deaths)),
  });
});
