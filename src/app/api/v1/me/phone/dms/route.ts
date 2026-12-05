import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { phoneDmThreadSummaryView } from '@/lib/api/views';
import { dmThreadList } from '@/lib/services/phone/dms.service';

/**
 * The DM app's inbox: one row per person who has DMed the reader, in any
 * story, newest first, with the last message and whether it's unread.
 *
 * The phone's apps each live under `/api/v1/me/phone/<app>`: `dms` now, `bank`
 * and `calendar` next. Free and read-only: browsing the phone never costs
 * battery. Empty for a guest and for a reader `PHONE_APPS` doesn't cover.
 */
export const GET = withUser(async (user) => {
  const threads = await dmThreadList(user);
  return json({ threads: threads.map(phoneDmThreadSummaryView) });
});
