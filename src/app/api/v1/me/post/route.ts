import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { postEmailView } from '@/lib/api/views';
import { postEmails } from '@/lib/services/post/post.service';

/**
 * post, the laptop's mail app: the player's own past emails, across every
 * story, newest first, at most 50, and whether they answered each. The app
 * shows them under "from earlier stories", beside the email on the beat.
 *
 * Free and read-only, like the phone's apps. Empty for a guest and for a
 * player `MORE_SURFACES` doesn't cover.
 */
export const GET = withUser(async (user, request) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };
  const emails = await postEmails(user, reading);
  return json({ emails: emails.map(postEmailView) });
});
