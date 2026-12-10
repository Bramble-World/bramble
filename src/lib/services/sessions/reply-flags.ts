import type Redis from 'ioredis';
import { redis } from '@/lib/redis/client';
import { ReplyLimitError } from '@/lib/utils/errors';

/**
 * The typed replies throttle: after 5 replies flagged by moderation in 10
 * minutes, a player's typed replies aren't checked (or sent) until the 10
 * minutes are up, and they pick a choice meanwhile (`REPLY_LIMITED`).
 *
 * A count per player in Redis, like the guest limits (`ip-limit.ts`): a fixed
 * window that the first flag opens, `SET NX EX` then `INCR`, so a process that
 * dies between the two still leaves a key that expires. The key is the
 * player's id and the value a number: never the reply, nor why it was flagged.
 *
 * Redis failing never stops a reply: the throttle is a brake on someone
 * fishing for what moderation lets through, and moderation itself still runs
 * on every reply, so a reply is never sent unchecked whichever way this goes.
 */
export const REPLY_FLAG_LIMIT = 5;
export const REPLY_FLAG_WINDOW_SECONDS = 10 * 60;

export type FlagStore = Pick<Redis, 'get' | 'set' | 'incr' | 'ttl'>;

const keyFor = (userId: string) => `replyflags:${userId}`;

function store(): FlagStore {
  return redis('typed replies cannot be throttled');
}

/** Refuses with `REPLY_LIMITED` (and the seconds left) once the player has had 5 flagged. */
export async function assertUnderReplyFlagLimit(
  userId: string,
  counts: () => FlagStore = store
): Promise<void> {
  let count: number;
  let ttl: number;
  try {
    const kept = counts();
    count = Number((await kept.get(keyFor(userId))) ?? 0);
    if (count < REPLY_FLAG_LIMIT) return;
    ttl = await kept.ttl(keyFor(userId));
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'reply_flags_unavailable', stage: 'read', reason: reasonOf(error) })
    );
    return;
  }
  throw new ReplyLimitError(ttl > 0 ? ttl : REPLY_FLAG_WINDOW_SECONDS);
}

/** Counts one flagged reply in the player's window. Never throws. */
export async function countReplyFlag(
  userId: string,
  counts: () => FlagStore = store
): Promise<void> {
  try {
    const kept = counts();
    await kept.set(keyFor(userId), 0, 'EX', REPLY_FLAG_WINDOW_SECONDS, 'NX');
    await kept.incr(keyFor(userId));
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'reply_flags_unavailable', stage: 'count', reason: reasonOf(error) })
    );
  }
}

/** The kind of failure only: an error's message could say anything. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
