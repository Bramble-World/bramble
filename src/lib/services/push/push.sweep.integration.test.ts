import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

/** The sweep against a real database. Only Apple is stubbed. */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake', PUSH_ENABLED: 'true' } };
});
vi.mock('./apns', () => ({ apnsConfigured: () => true, sendPush: vi.fn() }));
const tracked = vi.hoisted(() => [] as Array<{ name: string; properties: unknown }>);
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return {
    ...actual,
    track: vi.fn(async (_userId: string, event: { name: string; properties: unknown }) => {
      tracked.push(event);
    }),
  };
});

const { env } = await import('@/env');
const { db } = await import('@/index');
const { pushDevices, pushSends, storyTurns, storylineSessions, turnChoices, turnSurfaces, users } =
  await import('@/db/schema/tables');
const { storyWaitingMessage } = await import('./push.policy');
const apns = vi.mocked(await import('./apns'));
const storylines = await import('../storylines/storylines.service');
const { sweepPush } = await import('./push.sweep');

const CLERK = 'user_push_sweep';
const HOUR = 60 * 60 * 1000;
/** 15:00 in New York. */
const NOW = new Date('2026-11-04T20:00:00Z');

let userId: string;
let sessionId: string;

/**
 * Answered, because a session can only have one open turn. `respondedAt` only
 * when given: without one, a turn says nothing about when the player plays.
 */
async function addTurn(createdAt: Date, turnOrder: number, respondedAt: Date | null = null) {
  const [{ id }] = await db
    .insert(storyTurns)
    .values({ sessionId, turnOrder, narrativeContent: 'x', createdAt, selectedChoiceId: null })
    .returning({ id: storyTurns.id });
  const [choice] = await db
    .insert(turnChoices)
    .values({ turnId: id, label: 'x', orderIndex: 0 })
    .returning({ id: turnChoices.id });
  await db
    .update(storyTurns)
    .set({ selectedChoiceId: choice.id, respondedAt })
    .where(eq(storyTurns.id, id));
}

/** A New York wall-clock time in November 2026 (EST, UTC-5). */
const ny = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 10, day, hour + 5, minute));

/**
 * Eighteen beats answered at these New York hours (three days, twice an hour),
 * each written a minute before it was answered: the player's play window
 * starts at the first hour.
 */
async function playedAt(days: number[], hours: number[]) {
  let order = 1;
  for (const day of days) {
    for (const hour of hours) {
      for (const minute of [0, 20]) {
        const answered = ny(day, hour, minute);
        await addTurn(new Date(answered.getTime() - 60_000), order, answered);
        order += 1;
      }
    }
  }
}

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
  [{ id: userId }] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'push-sweep@test.local' })
    .returning({ id: users.id });
  const storyline = await storylines.createStoryline(userId, {
    title: 'A story',
    sourceSurface: 'imessage',
    tone: 'wistful',
  });
  [{ id: sessionId }] = await db
    .insert(storylineSessions)
    .values({ storylineId: storyline.id, userId })
    .returning({ id: storylineSessions.id });
  await db.insert(pushDevices).values({
    userId,
    token: 'ef'.repeat(32),
    environment: 'production',
    timeZone: 'America/New_York',
    lastSeenAt: new Date(NOW.getTime() - 30 * HOUR),
  });
});

beforeEach(async () => {
  await db.delete(pushSends).where(eq(pushSends.userId, userId));
  await db.delete(storyTurns).where(eq(storyTurns.sessionId, sessionId));
  await db.update(users).set({ pushEnabled: true }).where(eq(users.id, userId));
  (env as { PUSH_ENABLED?: string }).PUSH_ENABLED = 'true';
  apns.sendPush.mockReset();
  apns.sendPush.mockResolvedValue({ kind: 'delivered' });
  tracked.length = 0;
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.clerkId, [CLERK]));
});

const sent = () => db.select().from(pushSends).where(eq(pushSends.userId, userId));

describe('sweepPush', () => {
  it('sends what is due, once however often it runs', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);

    expect(await sweepPush(NOW)).toMatchObject({ delivered: 1 });
    expect(await sweepPush(NOW)).toMatchObject({ delivered: 0 });

    expect(apns.sendPush).toHaveBeenCalledOnce();
    expect(await sent()).toMatchObject([{ kind: 'story_waiting', ordinal: 0 }]);
  });

  it('words "story waiting" the same for everyone, texts waiting or not (the test is over)', async () => {
    const [{ id: open }] = await db
      .insert(storyTurns)
      .values({
        sessionId,
        turnOrder: 1,
        narrativeContent: 'x',
        createdAt: new Date(NOW.getTime() - 30 * HOUR),
      })
      .returning({ id: storyTurns.id });
    await db.insert(turnSurfaces).values({
      turnId: open,
      position: 0,
      type: 'imessage_notifications',
      version: 1,
      payload: { notifications: [{ text: 'a' }, { text: 'b' }] },
    });

    await sweepPush(NOW);
    expect(apns.sendPush.mock.calls[0][1]).toEqual({
      title: 'your story’s waiting.',
      body: 'pick up where you left off.',
    });
  });

  it('says "your next episode\'s waiting." at an episode break, as story_waiting', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await db
      .update(storyTurns)
      .set({ episode: 2, endsEpisode: true })
      .where(eq(storyTurns.sessionId, sessionId));

    expect(await sweepPush(NOW)).toMatchObject({ delivered: 1 });
    expect(apns.sendPush.mock.calls[0][1]).toEqual({
      title: 'your next episode’s waiting.',
      body: 'pick up where you left off.',
    });
    expect(await sent()).toMatchObject([{ kind: 'story_waiting', ordinal: 0 }]);
  });

  it('keeps the usual words when the latest beat ends no episode', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await db
      .update(storyTurns)
      .set({ episode: 2, endsEpisode: false })
      .where(eq(storyTurns.sessionId, sessionId));

    await sweepPush(NOW);
    expect(apns.sendPush.mock.calls[0][1]).toEqual(storyWaitingMessage().message);
  });

  it('holds "story waiting" back while a reply in the story is owed', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(NOW.getTime() + HOUR), replyDueKind: 'tonight' })
      .where(eq(storylineSessions.id, sessionId));

    await sweepPush(NOW);
    expect(apns.sendPush).not.toHaveBeenCalled();

    await db
      .update(storylineSessions)
      .set({ replyDueAt: null, replyDueKind: null })
      .where(eq(storylineSessions.id, sessionId));
  });

  it('tells the battery from a story waiting', async () => {
    // 20 spent a few minutes apart: the battery was under a point after the last.
    for (let i = 0; i < 20; i += 1) {
      await addTurn(new Date(NOW.getTime() - (30 + i * 0.01) * HOUR), i + 1);
    }
    await sweepPush(NOW);
    expect(await sent()).toMatchObject([{ kind: 'battery_back' }]);
  });

  it('counts nothing when nothing arrived, so the next run tries again', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    apns.sendPush.mockResolvedValueOnce({ kind: 'failed', reason: 'TooManyRequests' });

    expect(await sweepPush(NOW)).toMatchObject({ undelivered: 1 });
    expect(await sent()).toEqual([]);
    expect(await sweepPush(NOW)).toMatchObject({ delivered: 1 });
  });

  it('respects the switch in settings', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await db.update(users).set({ pushEnabled: false }).where(eq(users.id, userId));

    await sweepPush(NOW);
    expect(apns.sendPush).not.toHaveBeenCalled();
  });

  it('sends "story waiting" at the player’s play window, not before', async () => {
    // An evening player: 20:00–23:00 in New York.
    await playedAt([1, 2, 3], [20, 21, 22]);

    expect(await sweepPush(ny(5, 15))).toMatchObject({ delivered: 0 });
    expect(apns.sendPush).not.toHaveBeenCalled();

    expect(await sweepPush(ny(5, 20, 30))).toMatchObject({ delivered: 1 });
    expect(await sent()).toMatchObject([{ kind: 'story_waiting', ordinal: 0 }]);
    expect(tracked).toContainEqual({
      name: 'push_sent',
      properties: {
        kind: 'story_waiting',
        copy: 'today',
        window_known: true,
        hours_from_window: 0,
      },
    });
  });

  it('never between 00:00 and 08:00, even for a player whose window is then', async () => {
    // A night owl: 01:00–04:00, so their window opens at 23:30 the evening before.
    await playedAt([2, 3, 4], [1, 2, 3]);

    expect(await sweepPush(ny(6, 1, 30))).toMatchObject({ delivered: 0 });
    expect(await sweepPush(ny(5, 22))).toMatchObject({ delivered: 0 });
    expect(apns.sendPush).not.toHaveBeenCalled();

    expect(await sweepPush(ny(5, 23, 40))).toMatchObject({ delivered: 1 });
  });

  it('keeps 09:00–22:00 for a player whose window isn’t known yet', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    expect(await sweepPush(ny(4, 22, 30))).toMatchObject({ delivered: 0 });
    expect(await sweepPush(ny(4, 21, 30))).toMatchObject({ delivered: 1 });
    expect(tracked).toContainEqual({
      name: 'push_sent',
      properties: {
        kind: 'story_waiting',
        copy: 'today',
        window_known: false,
        hours_from_window: null,
      },
    });
  });

  it('holds "story waiting" back while a reply’s notification is held for the window', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await db
      .update(storyTurns)
      .set({
        pushHeldUntil: new Date(NOW.getTime() + HOUR),
        pushHeldMessage: { title: 't', body: 'b' },
      })
      .where(eq(storyTurns.sessionId, sessionId));

    await sweepPush(NOW);
    expect(apns.sendPush).not.toHaveBeenCalled();
  });

  it('does nothing unless PUSH_ENABLED is true', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    (env as { PUSH_ENABLED?: string }).PUSH_ENABLED = undefined;

    expect(await sweepPush(NOW)).toEqual({ due: 0, delivered: 0, undelivered: 0 });
    expect(apns.sendPush).not.toHaveBeenCalled();
  });
});

/**
 * A player in a life (the life game, unit B3) is sent the battery and "your
 * life is waiting", and nothing else: never a story's notification, whoever
 * asks for it, and never a name.
 */
const { storylines: storylinesTable } = await import('@/db/schema/tables');
const { sendToUser } = await import('./push.service');
const { MESSAGES, LIFE_BATTERY_BACK } = await import('./push.policy');
const { LIFE_PUSH_KINDS } = await import('./push.types');

describe('a player in a life', () => {
  /** Makes the test's session a life, and back. */
  async function asLife(on: boolean, endedAt: Date | null = null) {
    const [row] = await db
      .update(storylineSessions)
      .set({
        stage: on ? 2 : null,
        age: on ? 19 : null,
        lifeDate: on ? '2030-03-01' : null,
        endedAt,
      })
      .where(eq(storylineSessions.id, sessionId))
      .returning({ storylineId: storylineSessions.storylineId });
    await db
      .update(storylinesTable)
      .set({ lifeSheet: on ? {} : null })
      .where(eq(storylinesTable.id, row.storylineId));
  }
  beforeEach(() => asLife(true));
  afterAll(() => asLife(false));

  it('is sent "your life is waiting." where a story\'s player gets "story waiting", and counted the same', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);

    expect(await sweepPush(NOW)).toMatchObject({ delivered: 1 });
    expect(apns.sendPush.mock.calls[0][1]).toEqual({
      title: 'your life is waiting.',
      body: 'pick up where you left off.',
    });
    expect(apns.sendPush.mock.calls[0][2]).toBe('life_waiting');
    expect(await sent()).toMatchObject([{ kind: 'life_waiting', ordinal: 0 }]);
    expect(tracked.at(-1)).toMatchObject({
      name: 'push_sent',
      properties: { kind: 'life_waiting' },
    });
    // Once, however often it runs: the first is counted as "story waiting" is.
    expect(await sweepPush(NOW)).toMatchObject({ delivered: 0 });
    expect(apns.sendPush).toHaveBeenCalledOnce();
  });

  it('is told the battery is back, with their life in place of a story', async () => {
    for (let i = 0; i < 20; i += 1) {
      await addTurn(new Date(NOW.getTime() - (30 + i * 0.01) * HOUR), i + 1);
    }
    await sweepPush(NOW);
    expect(await sent()).toMatchObject([{ kind: 'battery_back' }]);
    expect(apns.sendPush.mock.calls[0][1]).toEqual(LIFE_BATTERY_BACK);
    expect(LIFE_BATTERY_BACK).toEqual({
      title: 'your phone has charged.',
      body: 'your life is waiting.',
    });
  });

  it("is not held back by a reply owed in a story, and never sent an episode's wording", async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await db
      .update(storyTurns)
      .set({ episode: 2, endsEpisode: true })
      .where(eq(storyTurns.sessionId, sessionId));
    await sweepPush(NOW);
    expect(apns.sendPush.mock.calls[0][1]).toEqual(MESSAGES.life_waiting);
  });

  it('is sent nothing once the life has ended', async () => {
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    await asLife(true, new Date(NOW.getTime() - 29 * HOUR));
    expect(await sweepPush(NOW)).toMatchObject({ due: 0, delivered: 0 });
    expect(apns.sendPush).not.toHaveBeenCalled();
    expect(await sent()).toEqual([]);
  });

  it("is not recorded as sent a story's notification the account's life holds back: nothing is due, and no row is written", async () => {
    // The session with the latest beat is a story's again, and the account
    // has a life of its own, just dealt, with no beat yet: the block is the
    // account's, not the session's.
    await asLife(false);
    const life = await storylines.createStoryline(userId, {
      title: 'A life',
      sourceSurface: 'imessage',
      tone: 'wistful',
    });
    await db.update(storylinesTable).set({ lifeSheet: {} }).where(eq(storylinesTable.id, life.id));
    await db
      .insert(storylineSessions)
      .values({ storylineId: life.id, userId, stage: 1, age: 16, lifeDate: '2030-03-01' });
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    // Not due at all: no row is claimed, so none has to be taken back.
    try {
      expect(await sweepPush(NOW)).toEqual({ due: 0, delivered: 0, undelivered: 0 });
    } finally {
      await db.delete(storylinesTable).where(eq(storylinesTable.id, life.id));
    }
    expect(apns.sendPush).not.toHaveBeenCalled();
    expect(await sent()).toEqual([]);

    // Without the life, the same beat is "story waiting", as ever.
    expect(await sweepPush(NOW)).toEqual({ due: 1, delivered: 1, undelivered: 0 });
    expect(await sent()).toMatchObject([{ kind: 'story_waiting' }]);
  });

  it("is still told the battery is back when the latest beat is a story's, in their life's words", async () => {
    // The battery is the account's: a life just dealt, with no beat yet,
    // doesn't hold it back because the latest beat spent was a story's.
    await asLife(false);
    const life = await storylines.createStoryline(userId, {
      title: 'A life',
      sourceSurface: 'imessage',
      tone: 'wistful',
    });
    await db.update(storylinesTable).set({ lifeSheet: {} }).where(eq(storylinesTable.id, life.id));
    await db
      .insert(storylineSessions)
      .values({ storylineId: life.id, userId, stage: 1, age: 16, lifeDate: '2030-03-01' });
    for (let i = 0; i < 20; i += 1) {
      await addTurn(new Date(NOW.getTime() - (30 + i * 0.01) * HOUR), i + 1);
    }
    try {
      expect(await sweepPush(NOW)).toEqual({ due: 1, delivered: 1, undelivered: 0 });
    } finally {
      await db.delete(storylinesTable).where(eq(storylinesTable.id, life.id));
    }
    expect(await sent()).toMatchObject([{ kind: 'battery_back' }]);
    expect(apns.sendPush.mock.calls[0][1]).toEqual(LIFE_BATTERY_BACK);
    expect(apns.sendPush.mock.calls[0][2]).toBe('battery_back');
  });

  it("is never sent a story's notification, whoever asks", async () => {
    const story = [
      'story_waiting',
      'story_ready',
      'reply_arrived',
      'duet_moved',
      'invite_accepted',
    ];
    // Every kind there is, is one or the other.
    expect([...story, ...LIFE_PUSH_KINDS].sort()).toEqual(Object.keys(MESSAGES).sort());
    for (const kind of story) {
      const result = await sendToUser(
        userId,
        MESSAGES[kind as keyof typeof MESSAGES],
        kind as never
      );
      expect(result).toEqual({ delivered: 0, removed: 0, failed: [] });
    }
    expect(apns.sendPush).not.toHaveBeenCalled();
    for (const kind of LIFE_PUSH_KINDS) {
      expect((await sendToUser(userId, MESSAGES[kind], kind)).delivered).toBe(1);
    }
    expect(apns.sendPush).toHaveBeenCalledTimes(LIFE_PUSH_KINDS.length);
    // No notification a life sends carries a name: the words are fixed.
    for (const message of [MESSAGES.life_waiting, LIFE_BATTERY_BACK]) {
      expect(`${message.title} ${message.body}`).toMatch(/^[a-z’ .]+$/);
    }
  });

  it("leaves a story's player exactly as they were", async () => {
    await asLife(false);
    await addTurn(new Date(NOW.getTime() - 30 * HOUR), 1);
    expect(await sweepPush(NOW)).toMatchObject({ delivered: 1 });
    expect(await sent()).toMatchObject([{ kind: 'story_waiting', ordinal: 0 }]);
    expect(apns.sendPush.mock.calls[0][1]).toEqual(storyWaitingMessage().message);
    expect(apns.sendPush.mock.calls[0][2]).toBe('story_waiting');
    for (const kind of ['story_ready', 'reply_arrived', 'duet_moved', 'invite_accepted'] as const) {
      expect((await sendToUser(userId, MESSAGES[kind], kind)).delivered).toBe(1);
    }
  });
});
