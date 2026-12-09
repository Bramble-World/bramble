import { z } from 'zod';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { parseBody } from '@/lib/api/params';
import { track } from '@/lib/analytics/analytics';
import { PRONOUNS, setOwnPronouns } from '@/lib/services/persons/self';

const bodySchema = z.object({
  pronouns: z.enum(PRONOUNS),
  /**
   * Which screen asked, for analytics only: missing, null or unknown (a newer
   * app's screen) is `settings`, so it never costs the player their pronouns.
   */
  source: z.enum(['onboarding', 'settings', 'ask']).catch('settings'),
});

/**
 * The player's own pronouns, so stories refer to them as they would.
 *
 * Kept on their self person (`persons.pronouns`), which is made now for an
 * account that has none. A guest may set them too; they move with the guest's
 * self when it's claimed (`guests.claim.ts`). Separate from
 * `/me/preferences`, whose body is the whole of that resource.
 *
 * `you_pronouns_set` says where they were set, never what to: the value goes
 * only to the column and, from there, to the story prompts.
 */
export const PUT = withUser(async (user, request) => {
  const { pronouns, source } = await parseBody(request, bodySchema);
  const saved = await setOwnPronouns(user.id, pronouns);
  await track(user.id, { name: 'you_pronouns_set', properties: { source } });
  return json({ pronouns: saved });
});
