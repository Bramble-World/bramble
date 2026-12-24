import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { assertClientPlaysLives } from '@/lib/api/client-version';
import { lifeDealView } from '@/lib/api/views';
import { getOrCreateDeal } from '@/lib/services/life/deal.service';

/**
 * The life on offer (the life game): the player's open deal, dealt now if
 * they have none. **201** when a life was just dealt, **200** with the deal
 * they already have: a repeat is answered, never refused, and costs nothing.
 *
 * A guest may be dealt a life: onboarding deals one before sign-up. Dealing
 * is free (no battery). One model call writes the sheet, so this can take a
 * few seconds and can fail with the generation codes; nothing is kept then,
 * and asking again deals another. Two requests at once write one sheet: the
 * second waits for the first's and gets it with **200** (or deals itself if
 * the first fails).
 *
 * 409 `LIFE_IN_PROGRESS` while the player is living a life. 404 for an app
 * that doesn't play lives (`MIN_IOS_BUILD_FOR_LIVES`).
 */
export const POST = withUser(async (user, request) => {
  assertClientPlaysLives(request);
  const { deal, created } = await getOrCreateDeal(user);
  return json({ deal: lifeDealView(deal) }, { status: created ? 201 : 200 });
});
