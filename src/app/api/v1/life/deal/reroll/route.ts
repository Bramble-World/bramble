import { z } from 'zod';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { parseBody } from '@/lib/api/params';
import { assertClientPlaysLives } from '@/lib/api/client-version';
import { lifeDealView } from '@/lib/api/views';
import { rerollDeal } from '@/lib/services/life/deal.service';
import { REROLLS_PER_DEAL } from '@/lib/life/deal/sheet';

const bodySchema = z.object({
  /** The deal on screen, from `POST /api/v1/life/deal`. */
  dealId: z
    .string()
    .uuid()
    // The iPhone sends ids in capitals (Swift's UUID); stored ids are lower-case.
    .transform((id) => id.toLowerCase()),
  /** Its `rerollsLeft` as shown: which life of the deal is being re-rolled. */
  rerollsLeft: z.number().int().min(0).max(REROLLS_PER_DEAL),
});

/**
 * Deals the open deal again (the life game): a new life in its place, with
 * one re-roll fewer left. Two per deal, then 409 `NO_REROLLS_LEFT`. Free, and
 * open to a guest, as dealing is.
 *
 * The body names the deal and the `rerollsLeft` the app was showing. If a
 * re-roll has replaced that life since, 409 `DEAL_CHANGED` and nothing is
 * used: read the deal again. Two taps at once use one re-roll and one model
 * call, and both get the same new life (the second waits for the first's).
 *
 * 404 `NOT_FOUND` with no open deal of that id (ask for one first), or for an
 * app that doesn't play lives.
 */
export const POST = withUser(async (user, request) => {
  assertClientPlaysLives(request);
  const seen = await parseBody(request, bodySchema);
  return json({ deal: lifeDealView(await rerollDeal(user, seen)) });
});
