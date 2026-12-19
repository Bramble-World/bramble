import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { phoneGroupThreadView } from '@/lib/api/views';
import { groupThread } from '@/lib/services/phone/texts.service';

type Params = { params: Promise<{ groupId: string }> };

/**
 * One group chat in a life (the life game): everyone's messages and the
 * replies the reader sent to the group, oldest first. The id is the one on a
 * beat's `group_messages` surface (`group.id`).
 *
 * 404 for a group that isn't the reader's, for an app that doesn't play lives
 * (which is shown nothing of a life), and when the reader has no phone history
 * (a guest, or not covered by `PHONE_APPS`). Free and read-only.
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  const reading = { lives: clientPlaysLives(request) };
  const groupId = uuidParam((await params).groupId, 'groupId');
  const { thread, storyTitle, truncated } = await groupThread(user, groupId, reading);
  return json({ thread: phoneGroupThreadView(thread, storyTitle, truncated) });
});
