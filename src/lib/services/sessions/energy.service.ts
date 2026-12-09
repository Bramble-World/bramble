import { RateLimitError, SignupRequiredError } from '@/lib/utils/errors';
import * as reader from './sessions.reader';
import * as userReader from '../users/users.reader';
import { track } from '@/lib/analytics/analytics';
import type { UserRole } from '../users/users.types';

/**
 * How much a reader may play, and when more becomes available.
 *
 * Playing a turn is the only thing in this product that spends money on demand,
 * so it is bounded: each turn spends a point of a battery that holds
 * `ENERGY_LIMIT`.
 *
 * **A steady refill.** The battery gains one point (5% on the iPhone) every
 * hour, cumulatively, up to the cap: empty to full in 20 hours. It replaced a
 * sliding window (2026-12-09, the product owner's call), in which each point
 * came back exactly 24 hours after it was spent. Under that rule a player who
 * spent all twenty in an afternoon came back the next morning to an empty
 * battery, because nothing they had spent was a day old yet, and the data
 * showed them leaving there. Now the afternoon player comes back to most of a
 * battery, and the rule is one line in the app: "+5% every hour". There is
 * still no midnight reset and so still no timezone to decide. A steady player
 * can now play up to 24 beats a day rather than 20; that cost was accepted.
 *
 * **Derived, never stored.** The balance is computed from the times of the
 * turns in `story_turns` that spent a point (`free = false`), as a token bucket
 * (`batteryAt`), rather than kept in a column that is incremented. Three things
 * follow for free: a generation that fails writes no turn and therefore charges
 * nothing, without a refund path to get wrong; the balance cannot drift from
 * reality, because it is read from the turns themselves; and the moment the
 * next point arrives is exact rather than approximated.
 *
 * **Admins are unlimited.** The team plays its own game far past twenty turns a
 * day, so an admin (`users.role`, copied from Clerk) always has a full balance
 * and is never refused. Still derived, never stored: nothing is written for
 * them, and removing the role brings the ordinary balance straight back,
 * counted from the turns they played in the lookback.
 */

/**
 * The most points the battery holds: turns a reader can play back to back from
 * full.
 *
 * A volume limit, not a cost one, and the difference matters. A turn late in a
 * long playthrough costs considerably more than an early one, because the
 * consequence stage that follows it sends the whole timeline. Defending this
 * number properly needs the token counts that `GenerationMeta` currently
 * captures and discards.
 */
export const ENERGY_LIMIT = 20;

/** How long one point takes to come back: an hour, so 5% an hour on the iPhone. */
export const POINT_MS = 60 * 60 * 1000;

/**
 * How far back the turns are read.
 *
 * The bucket is taken to be full at the start of the lookback. That is exact for
 * anyone who was full at any moment in it, because a full bucket forgets
 * everything before: from that moment on the true balance and this one are the
 * same. An empty bucket refills in 20 hours, so a player has to have played
 * steadily at the cap for the whole 48 hours not to have been full somewhere in
 * them, and even then the error is only ever in their favour (they are started
 * full, never emptier than they truly were).
 */
export const ENERGY_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** The bucket's capacity in its own unit, milliseconds of refill. */
const CAPACITY_MS = ENERGY_LIMIT * POINT_MS;

export type Energy = {
  /** Whole points, 0..limit. */
  remaining: number;
  limit: number;
  /**
   * When the next whole point arrives, or null when full.
   *
   * With a point arriving every hour, at most an hour away; further only when
   * a concurrent overshoot left the balance in debt (`batteryAt`).
   */
  resetsAt: Date | null;
  /**
   * When the balance is full again, or null when it already is. The iPhone's
   * battery shows it as "full again".
   */
  fullAt: Date | null;
};

/**
 * The battery's balance in milliseconds of refill (`POINT_MS` to a point) at
 * `now`, from the times points were spent. Pure.
 *
 * A token bucket: full at the start of the lookback (`ENERGY_LOOKBACK_MS`);
 * for each spend in time order, refill for the time since the one before,
 * capped at the limit, then take a point; finally refill up to `now`. Whole
 * milliseconds throughout, so there is no rounding to drift.
 *
 * May be negative: the check cannot be held in a transaction across a model
 * call, so a burst of concurrent requests can overshoot the cap slightly, and
 * the debt is kept so it is repaid before the next point counts. Spends before
 * the lookback are ignored; one after `now` (written while it was read) is
 * counted as at `now`.
 */
export function batteryMsAt(spentAt: ReadonlyArray<Date>, now: Date): number {
  const end = now.getTime();
  const start = end - ENERGY_LOOKBACK_MS;
  const times = spentAt
    .map((at) => Math.min(at.getTime(), end))
    .filter((at) => at >= start)
    .sort((a, b) => a - b);

  let balance = CAPACITY_MS;
  let previous = start;
  for (const at of times) {
    balance = Math.min(CAPACITY_MS, balance + (at - previous)) - POINT_MS;
    previous = at;
  }
  return Math.min(CAPACITY_MS, balance + (end - previous));
}

/** The `Energy` a balance in milliseconds (`batteryMsAt`) reads as at `now`. */
export function energyOf(balanceMs: number, now: Date): Energy {
  if (balanceMs >= CAPACITY_MS) return full();
  // Clamped at zero: a debt is a true statement that no client should render.
  const remaining = Math.min(ENERGY_LIMIT, Math.max(0, Math.floor(balanceMs / POINT_MS)));
  const at = now.getTime();
  return {
    remaining,
    limit: ENERGY_LIMIT,
    resetsAt: new Date(at + (remaining + 1) * POINT_MS - balanceMs),
    fullAt: new Date(at + CAPACITY_MS - balanceMs),
  };
}

/** The battery at `now`, from the times points were spent. Pure. */
export function batteryAt(spentAt: ReadonlyArray<Date>, now: Date): Energy {
  return energyOf(batteryMsAt(spentAt, now), now);
}

/**
 * When the battery reaches `points` whole points after `at`, or null when it
 * already holds that many then. Pure.
 *
 * What the push sweep's "battery back" reads at a player's last turn: whether
 * they ran out (below one point), and when it's worth telling them it's back.
 */
export function pointsBackAt(spentAt: ReadonlyArray<Date>, at: Date, points: number): Date | null {
  const balance = batteryMsAt(spentAt, at);
  const target = Math.min(points, ENERGY_LIMIT) * POINT_MS;
  if (balance >= target) return null;
  // Below the cap the refill is a straight line, so this is exact.
  return new Date(at.getTime() + target - balance);
}

/** A full balance, nothing coming back: always an admin's, and anyone's when full. */
function full(): Energy {
  return {
    remaining: ENERGY_LIMIT,
    limit: ENERGY_LIMIT,
    resetsAt: null,
    fullAt: null,
  };
}

/**
 * The reader's balance.
 *
 * Pass `role` when the caller already holds the user row (every request does),
 * so a turn costs no extra read; without it, the role is read here. Either way
 * the answer is the database's, never a guess.
 */
export async function energyFor(userId: string, role?: UserRole): Promise<Energy> {
  const admin = role === undefined ? await userReader.isAdmin(userId) : role === 'admin';
  if (admin) return full();

  const now = new Date();
  const spent = await reader.spentTurnTimesSince(
    userId,
    new Date(now.getTime() - ENERGY_LOOKBACK_MS)
  );
  return batteryAt(spent, now);
}

/**
 * Refuses a turn when the reader has nothing left to spend.
 *
 * `RateLimitError` carries `retryAfter` in seconds, which `handleError` turns
 * into both a body field and a `Retry-After` header through a structural check —
 * so the wire contract this satisfies was already documented and already had
 * tests; the only thing missing was anything that threw it.
 *
 * At least one second, because a `Retry-After: 0` invites an immediate retry
 * that will fail for the same reason.
 *
 * Never throws for an admin, whose balance is always full (`energyFor`).
 */
export async function assertEnergy(userId: string, role?: UserRole): Promise<Energy> {
  const energy = await energyFor(userId, role);
  if (energy.remaining > 0) return energy;

  const seconds = energy.resetsAt
    ? Math.max(1, Math.ceil((energy.resetsAt.getTime() - Date.now()) / 1000))
    : 1;

  // Awaited so a serverless handler cannot exit before it is sent — the throw is
  // immediately after, and the response goes out with it.
  await track(userId, {
    name: 'energy_depleted',
    properties: { limit: energy.limit, retry_after_s: seconds },
  });

  throw new RateLimitError(seconds);
}

/**
 * Beats a guest may play before signing up: the scripted first one and two the
 * model writes.
 *
 * Enough to reach the cliffhanger the save prompt is built around, and few
 * enough that a guest — free and unauthenticated by design — costs at most two
 * turn generations and their consequences.
 */
export const GUEST_BEAT_LIMIT = 3;

/**
 * Refuses a new turn the reader may not have, by whichever rule applies to them.
 *
 * - **An account** spends energy, exactly as `assertEnergy` describes.
 * - **A guest** has no energy at all and is never told `RATE_LIMITED`. They
 *   have a fixed number of beats instead, counted the same way energy is — from
 *   the turns actually written, across everything they own, so a second
 *   playthrough cannot reset it — and past it they get `SIGNUP_REQUIRED`.
 *
 * The one place both rules are decided, so a caller cannot charge a guest energy
 * or let one past the limit by calling the wrong check. Read from the row rather
 * than taken from the caller: whether someone is a guest is the database's
 * answer, and it changes the instant they claim an account.
 *
 * Returns which guest beat the next turn will be, or null for an account, so the
 * caller can report `guest_beat_played` without counting again.
 *
 * `spends: false` for a beat that costs an account nothing and waits for no
 * battery (a morning text); a guest's beat limit still holds.
 */
export async function assertMayPlay(
  userId: string,
  { spends = true }: { spends?: boolean } = {}
): Promise<{ guestBeat: number | null; isAdmin: boolean }> {
  const user = await userReader.getUserById(userId);
  // Said here because the row is already read: the caller needn't read it again.
  const isAdmin = user?.role === 'admin';

  if (user?.isGuest) {
    const { used } = await reader.turnsCreatedSince(userId, new Date(0));
    if (used >= GUEST_BEAT_LIMIT) throw new SignupRequiredError();
    return { guestBeat: used + 1, isAdmin };
  }

  // A beat that spends nothing (a morning text, morning-text.ts) is never
  // held back for battery either: it was the story's idea, not the reader's.
  if (!spends) return { guestBeat: null, isAdmin };
  // The role from the row just read, so an admin costs no second query. A row
  // that isn't there is no admin: `assertEnergy` then counts as for anyone.
  await assertEnergy(userId, user?.role ?? 'player');
  return { guestBeat: null, isAdmin };
}
