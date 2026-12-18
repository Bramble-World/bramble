import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { assertClientPlaysLives } from '@/lib/api/client-version';
import { lifeDealView } from '@/lib/api/views';
import { rerollDeal } from '@/lib/services/life/deal.service';

/**
 * Deals the open deal again (the life game): a new life in its place, with
 * one re-roll fewer left. Two per deal, then 409 `NO_REROLLS_LEFT`. Free, and
 * open to a guest, as dealing is.
 *
 * 404 `NOT_FOUND` with no open deal (ask for one first), or for an app that
 * doesn't play lives.
 */
export const POST = withUser(async (user, request) => {
  assertClientPlaysLives(request);
  return json({ deal: lifeDealView(await rerollDeal(user)) });
});
