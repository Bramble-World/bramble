import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ life: false, reads: 0 }));
vi.mock('@/index', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => {
          state.reads += 1;
          return [{ id: 'device-1', token: 'ab'.repeat(32), environment: 'production' }];
        },
      }),
    }),
  },
}));
vi.mock('../life/deal.service', () => ({
  lifeInProgress: vi.fn(async () =>
    state.life ? { sessionId: 'session-1', storylineId: 'storyline-1' } : null
  ),
}));
vi.mock('./apns', () => ({ sendPush: vi.fn(async () => ({ kind: 'delivered' })) }));

const apns = vi.mocked(await import('./apns'));
const { sendToUser } = await import('./push.service');
const { MESSAGES } = await import('./push.policy');
const { LIFE_PUSH_KINDS } = await import('./push.types');

const PUSH_KINDS = Object.keys(MESSAGES) as Array<keyof typeof MESSAGES>;

const STORY_KINDS = PUSH_KINDS.filter((kind) => !LIFE_PUSH_KINDS.includes(kind));

beforeEach(() => {
  state.life = false;
  state.reads = 0;
  apns.sendPush.mockClear();
});

describe("sendToUser, for an account with a life in progress (the block is the account's)", () => {
  it("refuses every story's notification before a device is read: nothing is sent", async () => {
    state.life = true;
    expect(STORY_KINDS.length).toBeGreaterThan(0);
    for (const kind of STORY_KINDS) {
      expect(await sendToUser('user-1', MESSAGES[kind], kind)).toEqual({
        delivered: 0,
        removed: 0,
        failed: [],
      });
    }
    expect(apns.sendPush).not.toHaveBeenCalled();
    expect(state.reads).toBe(0);
  });

  it("sends a life's own notifications, and one with no kind (a test push)", async () => {
    state.life = true;
    for (const kind of LIFE_PUSH_KINDS) {
      expect((await sendToUser('user-1', MESSAGES[kind], kind)).delivered).toBe(1);
    }
    expect((await sendToUser('user-1', { title: 't', body: 'b' })).delivered).toBe(1);
    expect(apns.sendPush).toHaveBeenCalledTimes(LIFE_PUSH_KINDS.length + 1);
  });

  it('sends every kind to an account with no life', async () => {
    for (const kind of PUSH_KINDS) {
      expect((await sendToUser('user-1', MESSAGES[kind], kind)).delivered).toBe(1);
    }
    expect(apns.sendPush).toHaveBeenCalledTimes(PUSH_KINDS.length);
  });
});
