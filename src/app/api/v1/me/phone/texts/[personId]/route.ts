import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { phoneTextThreadView } from '@/lib/api/views';
import { textThread } from '@/lib/services/phone/texts.service';

type Params = { params: Promise<{ personId: string }> };

/**
 * One person's texts across every story: theirs and the replies the reader
 * sent, oldest first. 404 for someone who isn't the reader's, has never texted
 * them, or when the reader has no phone history (a guest, or not covered by
 * `PHONE_APPS`).
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };

  const personId = uuidParam((await params).personId, 'personId');
  const { thread, storyTitle, truncated } = await textThread(user, personId, reading);
  return json({ thread: phoneTextThreadView(thread, storyTitle, truncated) });
});
