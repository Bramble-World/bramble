import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReplyLimitError } from '@/lib/utils/errors';
import {
  assertUnderReplyFlagLimit,
  countReplyFlag,
  REPLY_FLAG_LIMIT,
  REPLY_FLAG_WINDOW_SECONDS,
  replyFlagKey,
  type FlagStore,
} from './reply-flags';

/** The four Redis commands, in memory, with a clock the test moves. */
function fakeStore() {
  let now = 0;
  const keys = new Map<string, { value: number; expiresAt: number }>();
  const live = (key: string) => {
    const entry = keys.get(key);
    if (entry && entry.expiresAt <= now) keys.delete(key);
    return keys.get(key);
  };
  const store = {
    async get(key: string) {
      const entry = live(key);
      return entry ? String(entry.value) : null;
    },
    async incr(key: string) {
      const entry = live(key) ?? { value: 0, expiresAt: Infinity };
      entry.value += 1;
      keys.set(key, entry);
      return entry.value;
    },
    async expire(key: string, seconds: number, mode: string) {
      const entry = live(key);
      if (!entry || mode !== 'NX' || entry.expiresAt !== Infinity) return 0;
      entry.expiresAt = now + seconds * 1000;
      return 1;
    },
    async ttl(key: string) {
      const entry = live(key);
      if (!entry) return -2;
      return entry.expiresAt === Infinity ? -1 : Math.ceil((entry.expiresAt - now) / 1000);
    },
  };
  return {
    counts: () => store as unknown as FlagStore,
    advance: (ms: number) => (now += ms),
    strand: (key: string, value: number) => keys.set(key, { value, expiresAt: Infinity }),
    ttl: (key: string) => store.ttl(key),
  };
}

const USER = 'u1';

afterEach(() => vi.restoreAllMocks());

describe('the typed replies throttle', () => {
  it(`refuses after ${REPLY_FLAG_LIMIT} flags, until 10 minutes after the first`, async () => {
    const { counts, advance } = fakeStore();
    for (let i = 0; i < REPLY_FLAG_LIMIT; i++) {
      await assertUnderReplyFlagLimit(USER, counts);
      await countReplyFlag(USER, counts);
      advance(60_000);
    }
    const error = await assertUnderReplyFlagLimit(USER, counts).catch((e) => e);
    expect(error).toBeInstanceOf(ReplyLimitError);
    expect((error as ReplyLimitError).retryAfter).toBe(REPLY_FLAG_WINDOW_SECONDS - 300);
    advance(300_000);
    await expect(assertUnderReplyFlagLimit(USER, counts)).resolves.toBeUndefined();
  });

  it('never leaves a count without an expiry', async () => {
    const { counts, strand, ttl } = fakeStore();
    // As a process that died between INCR and EXPIRE leaves it.
    strand(replyFlagKey(USER), 2);
    await countReplyFlag(USER, counts);
    expect(await ttl(replyFlagKey(USER))).toBe(REPLY_FLAG_WINDOW_SECONDS);
  });

  it('lets replies through to moderation when Redis is down, logging only the kind of failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const down = () => {
      throw new Error(`connect ECONNREFUSED for ${USER}`);
    };
    await expect(assertUnderReplyFlagLimit(USER, down)).resolves.toBeUndefined();
    await expect(countReplyFlag(USER, down)).resolves.toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).not.toContain('ECONNREFUSED');
  });
});
