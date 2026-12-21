import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import {
  phoneGroupThreadSummaryView,
  phoneTextThreadSummaryView,
  withDeadThread,
} from '@/lib/api/views';
import { castDeathsFor } from '@/lib/services/life/deaths.service';
import { groupThreadList, textThreadList } from '@/lib/services/phone/texts.service';

/**
 * The texts app's inbox: one row per person the reader has texted with, in
 * any story, newest first, with the last message, whether it's unread and the
 * story it's in. The DM app's design (`../dms`), from the beats' texts.
 *
 * Free and read-only: browsing the phone never costs battery. Empty for a
 * guest and for a reader `PHONE_APPS` doesn't cover.
 */
export const GET = withUser(async (user, request) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };
  const [threads, deaths] = await Promise.all([
    textThreadList(user, reading),
    // Someone who has died in a life: their thread stays, read only.
    castDeathsFor(user.id, reading),
  ]);
  // A life's group chats (the life game), only for an app that plays lives:
  // any other gets the body it always did, with no such key.
  const groups = reading.lives ? await groupThreadList(user, reading) : null;
  return json({
    threads: threads.map(({ thread, storyTitle }) =>
      withDeadThread(phoneTextThreadSummaryView(thread, storyTitle), deaths)
    ),
    ...(groups
      ? {
          groups: groups.map(({ thread, storyTitle }) =>
            phoneGroupThreadSummaryView(thread, storyTitle, deaths)
          ),
        }
      : {}),
  });
});
