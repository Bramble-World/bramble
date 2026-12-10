import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';

/**
 * The season swap (next.service.ts) against a real database and the fake
 * model: the player's own story from ChatGPT is offered at the next episode
 * break of a pool season or their first story, only to an app that shows it;
 * taking it shelves a pool season (or replaces a first story for good); after a
 * later story ends the shelved season is taken up again where it stopped.
 */

const captured: Array<{
  userId: string;
  event: { name: string; properties: Record<string, unknown> };
}> = [];

vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      EPISODES: 'on',
      PAUSES_ROLLOUT: 'admins',
      PAUSE_STORY_GOES_ON: 'off',
    },
  };
});
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return {
    ...actual,
    track: async (userId: string, event: never) => {
      captured.push({ userId, event });
    },
  };
});

const { db } = await import('@/index');
const { persons, storylines, storylineSessions, storyTemplates, storyTurns, users } =
  await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { sessionResponse: respond } = await import('@/lib/api/session-response');
const { clientShowsSeasonSwap, CLIENT_HEADER } = await import('@/lib/api/client-version');
const { getUserById } = await import('../users/users.reader');
const sessionReader = await import('../sessions/sessions.reader');
const {
  assertMayGoOnAtBreak,
  instantiateTemplate,
  nextStoryAndStatus,
  startNextStory: startNext,
} = await import('./next.service');
/** From an app that shows the season swap, unless said otherwise. */
const startNextStory = (
  userId: string,
  sessionId: string,
  opts: { how: 'countdown' | 'begin_now' | 'later'; clientShowsEpisodes?: boolean }
) => startNext(userId, sessionId, { clientShowsSeasonSwap: true, ...opts });
const sessionsService = await import('../sessions/sessions.service');
const { advanceSession, commitChoice } = await import('../generation/turns.service');
const { sweepReplies } = await import('../generation/reply.sweep');

const CLERK = 'user_season_swap_';
const SLUG = 'season-swap-test-seed';

let fake: ReturnType<typeof createFakeGenerator>;
let seedId: string;

async function newUser(name: string) {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@season-swap.local`, role: 'player' })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'You', isSelf: true });
  return user.id;
}

/** A season from the pool, already started and told in episodes. */
async function poolSeason(userId: string, templateId = seedId, content = 'close-friends') {
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, templateId, SEED_STORIES[content])
  );
  await db
    .update(storylineSessions)
    .set({ episodic: true })
    .where(eq(storylineSessions.id, sessionId));
  return sessionId;
}

/** A story written for this player from ChatGPT, ready. */
async function ownStory(userId: string, origin: 'chatgpt' | 'duet' = 'chatgpt') {
  const [row] = await db
    .insert(storyTemplates)
    .values({
      origin,
      userId,
      status: 'ready',
      content: SEED_STORIES['soft-launch'],
    })
    .returning({ id: storyTemplates.id });
  return row.id;
}

async function play(userId: string, sessionId: string) {
  const turn = await advanceSession(userId, sessionId, { generator: fake });
  if (!turn.isEnding) await commitChoice(userId, turn.id, turn.choices[0].id);
  return turn;
}

/** Plays to the end of the first episode: the break. */
async function toBreak(userId: string, sessionId: string) {
  let turn;
  do turn = await play(userId, sessionId);
  while (!turn.endsEpisode);
  return turn;
}

/** The session as an app of this build reads it. */
async function read(userId: string, sessionId: string, build = 55) {
  return respond((await getUserById(userId))!, sessionId, {
    phoneApps: true,
    seasonSwap: build >= 55,
  });
}

async function session(sessionId: string) {
  const [row] = await db
    .select()
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return row;
}

const events = (name: string) => captured.filter((c) => c.event.name === name);

beforeAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(eq(storyTemplates.slug, SLUG));
  const [seed] = await db
    .insert(storyTemplates)
    .values({ origin: 'seed', slug: SLUG, status: 'ready', content: SEED_STORIES['close-friends'] })
    .returning({ id: storyTemplates.id });
  seedId = seed.id;
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(eq(storyTemplates.slug, SLUG));
});

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  captured.length = 0;
  fake = createFakeGenerator();
  registerFixtures(fake);
});

describe('the gate', () => {
  it('is iOS build 55 and later', () => {
    const req = (v: string) =>
      new Request('http://x', { headers: { [CLIENT_HEADER]: v } }) as Request;
    expect(clientShowsSeasonSwap(req('ios/1.4 (55)'), 55)).toBe(true);
    expect(clientShowsSeasonSwap(req('ios/1.4 (54)'), 55)).toBe(false);
    expect(clientShowsSeasonSwap(req('macos/1.0 (99)'), 55)).toBe(false);
  });
});

describe('the offer at a break', () => {
  it('offers a ready ChatGPT story at a pool season’s break, and only there', async () => {
    const player = await newUser('offer');
    const sessionId = await poolSeason(player);
    const own = await ownStory(player);

    // Mid-episode: nothing changes.
    await play(player, sessionId);
    expect((await read(player, sessionId)).episodeBreak).toBeNull();

    await toBreak(player, sessionId);
    const view = await read(player, sessionId);
    expect(view.episodeBreak).toMatchObject({
      number: 1,
      nextStatus: 'ready',
      next: { fromChatGPT: true, resumes: false, title: SEED_STORIES['soft-launch'].title },
    });
    // Remembered as the session's pick.
    expect(await session(sessionId)).toMatchObject({
      nextTemplateId: own,
      nextPickReason: 'chatgpt',
    });

    // An older app: the break as before, with no offer at all.
    const old = await read(player, sessionId, 54);
    expect(old.episodeBreak).not.toBeNull();
    expect(old.episodeBreak).not.toHaveProperty('next');
  });

  it('is never offered inside a ChatGPT season, nor for a waiting story for two', async () => {
    const player = await newUser('never');
    // A ChatGPT season.
    const chatgptTemplate = await ownStory(player);
    const inChatGPT = await poolSeason(player, chatgptTemplate, 'soft-launch');
    await ownStory(player);
    await toBreak(player, inChatGPT);
    expect((await read(player, inChatGPT)).episodeBreak).toMatchObject({
      next: null,
      nextStatus: null,
    });

    // A story for two waiting, with no ChatGPT story: it waits for the season's end.
    const other = await newUser('duet');
    await ownStory(other, 'duet');
    const pool = await poolSeason(other);
    await toBreak(other, pool);
    expect((await read(other, pool)).episodeBreak).toMatchObject({ next: null, nextStatus: null });
    await expect(startNextStory(other, pool, { how: 'begin_now' })).rejects.toThrow();
  });

  it('lets an old build’s /turn just continue the season', async () => {
    const player = await newUser('old');
    const sessionId = await poolSeason(player);
    await ownStory(player);
    await toBreak(player, sessionId);
    const next = await advanceSession(player, sessionId, { generator: fake });
    expect(next).toMatchObject({ episode: 2 });
    expect((await session(sessionId)).shelvedAt).toBeNull();
  });
});

describe('taking it', () => {
  it('shelves a pool season, idempotently, and makes the new story current', async () => {
    const player = await newUser('shelve');
    const sessionId = await poolSeason(player);
    await ownStory(player);
    await toBreak(player, sessionId);

    const started = await startNextStory(player, sessionId, {
      how: 'begin_now',
      clientShowsEpisodes: true,
    });
    const again = await startNextStory(player, sessionId, { how: 'begin_now' });
    expect(again.sessionId).toBe(started.sessionId);

    expect(await session(sessionId)).toMatchObject({
      nextSessionId: started.sessionId,
      shelvedEpisode: 1,
      droppedAt: null,
      endedAt: null,
    });
    expect((await session(sessionId)).shelvedAt).not.toBeNull();
    expect((await sessionReader.currentPlaythrough(player))?.sessionId).toBe(started.sessionId);
    expect(events('season_shelved').map((e) => e.event.properties)).toEqual([
      { episode: 1, origin: 'seed', reply_pending: false },
    ]);
    expect(events('next_story_started').map((e) => e.event.properties)).toMatchObject([
      { origin: 'chatgpt', from: 'episode_break', resumed: false },
    ]);

    // Its first beat is free, like any next story's.
    const first = await advanceSession(player, started.sessionId, { generator: fake });
    const [row] = await db
      .select({ free: storyTurns.free })
      .from(storyTurns)
      .where(eq(storyTurns.id, first.id));
    expect(row.free).toBe(true);
  });

  it('replaces a first story for good', async () => {
    const player = await newUser('first');
    const sessionId = await poolSeason(player);
    const { storylineId } = await session(sessionId);
    await db
      .update(storylines)
      .set({ openingId: 'ARE_YOU_UP' })
      .where(eq(storylines.id, storylineId));
    await ownStory(player);
    await toBreak(player, sessionId);
    expect((await read(player, sessionId)).episodeBreak?.next?.fromChatGPT).toBe(true);

    const started = await startNextStory(player, sessionId, { how: 'begin_now' });
    const replaced = await session(sessionId);
    expect(replaced.shelvedAt).toBeNull();
    expect(replaced.droppedAt).not.toBeNull();
    expect((await sessionReader.currentPlaythrough(player))?.sessionId).toBe(started.sessionId);
    expect(events('season_replaced').map((e) => e.event.properties)).toEqual([{ episode: 1 }]);
  });

  it('keeps at most two on the shelf, dropping the oldest', async () => {
    const player = await newUser('shelf');
    const shelved: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const sessionId = await poolSeason(player);
      await ownStory(player);
      await toBreak(player, sessionId);
      await startNextStory(player, sessionId, { how: 'begin_now' });
      shelved.push(sessionId);
    }
    const rows = await db
      .select({
        id: storylineSessions.id,
        shelvedAt: storylineSessions.shelvedAt,
        droppedAt: storylineSessions.droppedAt,
      })
      .from(storylineSessions)
      .where(inArray(storylineSessions.id, shelved));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(shelved[0])).toMatchObject({ shelvedAt: null });
    expect(byId.get(shelved[0])?.droppedAt).not.toBeNull();
    expect(byId.get(shelved[1])?.shelvedAt).not.toBeNull();
    expect(byId.get(shelved[2])?.shelvedAt).not.toBeNull();
  });
});

describe('the shelf and the sweeps', () => {
  it('keeps a pending reply through the shelf, and the reply sweep skips it', async () => {
    const player = await newUser('reply');
    const sessionId = await poolSeason(player);
    await ownStory(player);
    await toBreak(player, sessionId);
    await startNextStory(player, sessionId, { how: 'begin_now' });
    const due = new Date(Date.now() - 60_000);
    await db
      .update(storylineSessions)
      .set({ replyDueAt: due, replyDueKind: 'soon' })
      .where(eq(storylineSessions.id, sessionId));

    await sweepReplies({ generator: fake });
    const kept = await session(sessionId);
    expect(kept.replyDueAt?.getTime()).toBe(due.getTime());
    expect(
      await db.select().from(storyTurns).where(eq(storyTurns.sessionId, sessionId))
    ).toHaveLength(4);
  });
});

describe('taking a shelved season up again', () => {
  it('resumes it after the next story ends: no second break, episode 2 with the hook, free', async () => {
    const player = await newUser('resume');
    const sessionId = await poolSeason(player);
    await ownStory(player);
    const breakBeat = await toBreak(player, sessionId);
    const started = await startNextStory(player, sessionId, { how: 'begin_now' });

    // The ChatGPT story, short and without episodes, played to its end.
    const own = await session(started.sessionId);
    await db
      .update(storylineSessions)
      .set({ episodic: false })
      .where(eq(storylineSessions.id, started.sessionId));
    await db.update(storylines).set({ targetBeats: 6 }).where(eq(storylines.id, own.storylineId));
    let turn;
    do turn = await play(player, started.sessionId);
    while (!turn.isEnding);

    const { next, nextStatus } = await nextStoryAndStatus(player, started.sessionId);
    expect(nextStatus).toBe('ready');
    expect(next).toMatchObject({
      resumes: true,
      resumeSessionId: sessionId,
      teaser: `previously: ${breakBeat.episodeHook}`,
    });
    expect((await session(started.sessionId)).nextPickReason).toBe('resume');

    const resumed = await startNextStory(player, started.sessionId, { how: 'countdown' });
    expect(resumed.sessionId).toBe(sessionId);
    const after = await session(sessionId);
    expect(after.shelvedAt).toBeNull();
    expect(after.resumedAt).not.toBeNull();
    expect(after.nextSessionId).toBeNull();
    expect((await sessionReader.currentPlaythrough(player))?.sessionId).toBe(sessionId);
    expect(events('season_resumed').map((e) => e.event.properties)).toEqual([
      { episodes_done: 1, days_shelved: '0' },
    ]);
    expect(events('next_story_started').at(-1)?.event.properties).toMatchObject({
      from: 'ending',
      resumed: true,
    });

    // No second break card.
    expect((await read(player, sessionId)).episodeBreak).toBeNull();

    const first = await advanceSession(player, sessionId, { generator: fake });
    expect(first).toMatchObject({ episode: 2 });
    const told = fake.foregroundCalls.findLast((c) => c.promptName.startsWith('turn.'))!;
    expect(told.prompt).toContain(`It ended on: ${breakBeat.episodeHook}`);
    const [row] = await db
      .select({ free: storyTurns.free })
      .from(storyTurns)
      .where(and(eq(storyTurns.id, first.id)));
    expect(row.free).toBe(true);

    // The beat after it is paid for as usual.
    await commitChoice(player, first.id, first.choices[0].id);
    const second = await advanceSession(player, sessionId, { generator: fake });
    const [paid] = await db
      .select({ free: storyTurns.free })
      .from(storyTurns)
      .where(eq(storyTurns.id, second.id));
    expect(paid.free).toBe(false);
  });
});

describe('a story begun from a scripted opening', () => {
  async function openedStory(userId: string) {
    const sessionId = await poolSeason(userId);
    const { storylineId } = await session(sessionId);
    await db
      .update(storylines)
      .set({ openingId: 'ARE_YOU_UP' })
      .where(eq(storylines.id, storylineId));
    return sessionId;
  }

  it('is replaced by a ready ChatGPT story at its break, with no "not now"', async () => {
    const player = await newUser('replaces');
    const sessionId = await openedStory(player);
    await ownStory(player);
    await toBreak(player, sessionId);
    expect((await read(player, sessionId)).episodeBreak).toMatchObject({
      nextStatus: 'ready',
      replaces: true,
      next: { fromChatGPT: true },
    });
    await expect(assertMayGoOnAtBreak(player, sessionId)).rejects.toMatchObject({
      code: 'NEXT_STORY_READY',
      statusCode: 409,
      retryAfter: undefined,
    });
  });

  it('waits while their story is being written, then goes on once the wait is over', async () => {
    const player = await newUser('waits');
    const sessionId = await openedStory(player);
    const [pending] = await db
      .insert(storyTemplates)
      .values({ origin: 'chatgpt', userId: player, status: 'generating' })
      .returning({ id: storyTemplates.id });
    await toBreak(player, sessionId);
    expect((await read(player, sessionId)).episodeBreak).toMatchObject({
      next: null,
      nextStatus: 'preparing',
      replaces: true,
    });
    await expect(assertMayGoOnAtBreak(player, sessionId)).rejects.toMatchObject({
      code: 'NEXT_STORY_READY',
      retryAfter: 2,
    });

    // Asked for more than 90 s ago: the story goes on as any other.
    await db
      .update(storyTemplates)
      .set({ createdAt: new Date(Date.now() - 120_000) })
      .where(eq(storyTemplates.id, pending.id));
    await expect(assertMayGoOnAtBreak(player, sessionId)).resolves.toBeUndefined();
    expect((await read(player, sessionId)).episodeBreak).toMatchObject({
      next: null,
      nextStatus: null,
      replaces: false,
    });
  });

  it('leaves a pool season an offer', async () => {
    const player = await newUser('offer-only');
    const sessionId = await poolSeason(player);
    await ownStory(player);
    await toBreak(player, sessionId);
    expect((await read(player, sessionId)).episodeBreak).toMatchObject({ replaces: false });
    await expect(assertMayGoOnAtBreak(player, sessionId)).resolves.toBeUndefined();
  });
});

describe('review fixes', () => {
  /** A pool season at its first break, with the player's own story ready. */
  async function atBreak(name: string) {
    const player = await newUser(name);
    const sessionId = await poolSeason(player);
    await ownStory(player);
    await toBreak(player, sessionId);
    return { player, sessionId };
  }

  const turnsOf = async (sessionId: string) =>
    db.select({ id: storyTurns.id }).from(storyTurns).where(eq(storyTurns.sessionId, sessionId));

  it('takes the swap at a break only from an app that shows it', async () => {
    const { player, sessionId } = await atBreak('ungated');
    await expect(
      startNext(player, sessionId, { how: 'begin_now', clientShowsSeasonSwap: false })
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await session(sessionId)).shelvedAt).toBeNull();
  });

  it('refuses to write into, answer in or resume a shelved season', async () => {
    const { player, sessionId } = await atBreak('refuse');
    await startNextStory(player, sessionId, { how: 'begin_now' });
    const before = (await turnsOf(sessionId)).length;
    await expect(advanceSession(player, sessionId, { generator: fake })).rejects.toMatchObject({
      code: 'STORY_NOT_CURRENT',
      statusCode: 409,
    });
    expect(await turnsOf(sessionId)).toHaveLength(before);
    const { storylineId } = await session(sessionId);
    await expect(sessionsService.resumeOrStart(player, storylineId)).rejects.toMatchObject({
      code: 'STORY_NOT_CURRENT',
    });
  });

  it('a beat written first takes the break away: the swap is refused, nothing shelved', async () => {
    const { player, sessionId } = await atBreak('turn-first');
    await advanceSession(player, sessionId, { generator: fake });
    await expect(startNextStory(player, sessionId, { how: 'begin_now' })).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(await session(sessionId)).toMatchObject({ shelvedAt: null, nextSessionId: null });
  });

  it('a swap taken while a beat is being written: the beat is never saved or charged', async () => {
    const { player, sessionId } = await atBreak('swap-first');
    const before = await turnsOf(sessionId);
    let swapped: Promise<{ sessionId: string }> | null = null;
    // The swap lands while the model is writing the beat.
    const racing = new Proxy(fake, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop !== 'run') return value;
        return async (...args: unknown[]) => {
          swapped ??= startNextStory(player, sessionId, { how: 'begin_now' });
          await swapped;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    await expect(advanceSession(player, sessionId, { generator: racing })).rejects.toMatchObject({
      code: 'STORY_NOT_CURRENT',
    });
    expect(swapped).not.toBeNull();
    expect((await session(sessionId)).shelvedAt).not.toBeNull();
    expect(await turnsOf(sessionId)).toHaveLength(before.length);
  });

  it('keeps naming what started after a resume, on a re-read and a second tap', async () => {
    const { player, sessionId } = await atBreak('stable');
    const started = await startNextStory(player, sessionId, { how: 'begin_now' });
    const own = await session(started.sessionId);
    await db
      .update(storylineSessions)
      .set({ episodic: false })
      .where(eq(storylineSessions.id, started.sessionId));
    await db.update(storylines).set({ targetBeats: 6 }).where(eq(storylines.id, own.storylineId));
    let turn;
    do turn = await play(player, started.sessionId);
    while (!turn.isEnding);
    // A second season on the shelf, which a re-choice would name instead.
    const other = await poolSeason(player);
    await db
      .update(storylineSessions)
      .set({ shelvedAt: new Date(), shelvedEpisode: 1, nextSessionId: started.sessionId })
      .where(eq(storylineSessions.id, other));

    const first = await nextStoryAndStatus(player, started.sessionId);
    const resumed = await startNextStory(player, started.sessionId, { how: 'begin_now' });
    const again = await startNextStory(player, started.sessionId, { how: 'begin_now' });
    expect(again.sessionId).toBe(resumed.sessionId);
    const reread = await nextStoryAndStatus(player, started.sessionId);
    expect(reread.next?.resumeSessionId).toBe(resumed.sessionId);
    expect(reread.next?.teaser).toBe(first.next?.teaser);
    expect((await session(started.sessionId)).nextTemplateId).toBeNull();
  });

  it('lets a pending reply go first, ahead of NEXT_STORY_READY', async () => {
    const player = await newUser('reply-first');
    const sessionId = await poolSeason(player);
    const { storylineId } = await session(sessionId);
    await db
      .update(storylines)
      .set({ openingId: 'ARE_YOU_UP' })
      .where(eq(storylines.id, storylineId));
    await ownStory(player);
    await toBreak(player, sessionId);
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() + 60_000), replyDueKind: 'soon' })
      .where(eq(storylineSessions.id, sessionId));
    await expect(assertMayGoOnAtBreak(player, sessionId)).resolves.toBeUndefined();
  });
});
