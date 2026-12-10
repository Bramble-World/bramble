import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';

/**
 * The first story replaced by the player's own, end to end: the real first
 * story (`POST /onboarding/story`, a 4-episode season for iOS build 55+),
 * played as a guest to the wall, signed up through `POST /guests/claim`, played
 * on to its break at beat 5, and then — through `/sessions/{id}`, `/turn` and
 * `/next` — replaced by a ChatGPT story that is ready, or waited for while it's
 * written, or not there at all; and below build 55 the short first story as before.
 *
 * season-swap.integration.test.ts fakes a first story by giving a pool season an
 * `openingId`; this is the real path. Stubbed as in guests.routes: Clerk on the
 * claim route and the account's requests, the analytics sink, and `after()`.
 */

const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      // The first season is gated only on the app.
      EPISODES: 'off',
      PAUSES_ROLLOUT: 'off',
    },
  };
});
vi.mock('@/lib/services/auth/auth.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/auth/auth.service')>();
  const requireClerkUserId = vi.fn();
  const clerkIdentity = vi.fn();
  return {
    ...actual,
    requireClerkUserId,
    clerkIdentity,
    // Guest tokens are verified for real; the account's Clerk session is the
    // stubbed Clerk id (requireCurrentUser calls Clerk inside its own module).
    requireCurrentUser: async (request: Request) => {
      if (request.headers.get('authorization') !== 'Bearer clerk-session-token') {
        return actual.requireCurrentUser(request);
      }
      const clerkId = await requireClerkUserId(request);
      const { getOrCreateFromClerk } = await import('@/lib/services/users/users.service');
      return getOrCreateFromClerk(clerkId, () => clerkIdentity(clerkId));
    },
  };
});
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return { ...actual, track: async () => {}, trackAlias: async () => {} };
});

const { db } = await import('@/index');
const { playerCanon, storylines, storylineSessions, storyTemplates, storyTurns, users } =
  await import('@/db/schema/tables');
const storylinesService = await import('@/lib/services/storylines/storylines.service');
const sessionsService = await import('@/lib/services/sessions/sessions.service');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { redis } = await import('@/lib/redis/client');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));

const guestsRoute = await import('@/app/api/v1/guests/route');
const claimRoute = await import('@/app/api/v1/guests/claim/route');
const storyRoute = await import('@/app/api/v1/onboarding/story/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const nextRoute = await import('@/app/api/v1/sessions/[sessionId]/next/route');
const worldRoute = await import('@/app/api/v1/world/route');

const CLERK = 'user_first_replaced_';
const ACCOUNT_TOKEN = 'clerk-session-token';
const guestIds: string[] = [];

let ipCounter = 0;
const freshIp = () => `198.51.100.${(ipCounter++ % 250) + 1}, 10.0.0.2`;
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

/** One player on one build: a guest token until they sign up, then their account. */
class Player {
  token = '';
  id = '';
  constructor(
    readonly name: string,
    readonly build: number
  ) {}

  request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return new Request(`http://api.test${path}`, {
      method,
      headers: {
        'x-bramble-client': `ios/1.4 (${this.build})`,
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async start() {
    const res = await guestsRoute.POST(
      this.request('POST', '/api/v1/guests', undefined, { 'x-forwarded-for': freshIp() })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    this.token = body.token;
    this.id = body.user.id;
    guestIds.push(this.id);
    const story = await storyRoute.POST(
      this.request('POST', '/api/v1/onboarding/story', {
        openingId: 'are_you_up',
        relationship: 'ex',
        name: 'Jordan',
        pronouns: 'they',
      }),
      ctx({})
    );
    expect(story.status).toBe(201);
    return (await story.json()).story as { sessionId: string; turn: Turn };
  }

  async signUp() {
    const clerkId = `${CLERK}${this.name}`;
    auth.requireClerkUserId.mockResolvedValue(clerkId);
    auth.clerkIdentity.mockResolvedValue({ email: `${clerkId}@first.local`, verified: true });
    const res = await claimRoute.POST(
      this.request(
        'POST',
        '/api/v1/guests/claim',
        { method: 'apple' },
        {
          'x-bramble-guest': this.token,
        }
      )
    );
    expect(res.status).toBe(200);
    expect((await res.json()).user.id).toBe(this.id);
    this.token = ACCOUNT_TOKEN;
  }

  turn(sessionId: string) {
    return turnRoute.POST(
      this.request('POST', `/api/v1/sessions/${sessionId}/turn`),
      ctx({ sessionId })
    );
  }

  async answer(sessionId: string, turn: Turn) {
    const res = await answerRoute.POST(
      this.request('POST', `/api/v1/sessions/${sessionId}/answer`, {
        turnId: turn.id,
        choiceId: turn.choices[0].id,
      }),
      ctx({ sessionId })
    );
    expect(res.status).toBe(200);
  }

  /** The next beat, written and answered (an ending is only read). */
  async play(sessionId: string): Promise<Turn> {
    const res = await this.turn(sessionId);
    expect(res.status).toBe(200);
    const { turn } = await res.json();
    if (!turn.isEnding) await this.answer(sessionId, turn);
    return turn;
  }

  async session(sessionId: string) {
    const res = await sessionRoute.GET(
      this.request('GET', `/api/v1/sessions/${sessionId}`),
      ctx({ sessionId })
    );
    expect(res.status).toBe(200);
    return (await res.json()).session;
  }

  async world() {
    const res = await worldRoute.GET(this.request('GET', '/api/v1/world'), ctx({}));
    expect(res.status).toBe(200);
    return res.json();
  }
}

type Turn = {
  id: string;
  isEnding: boolean;
  episode?: { number: number; of: number; endsHere: boolean; hook: string | null } | null;
  choices: { id: string }[];
};

/**
 * A first story played by a guest to the wall (beats 1–3), signed up, then on
 * to beat 5. Returns beat 5.
 */
async function toBeatFive(player: Player) {
  const { sessionId, turn: first } = await player.start();
  await player.answer(sessionId, first);
  await player.play(sessionId);
  await player.play(sessionId);
  // The wall: a guest is asked to sign up for beat 4.
  expect((await player.turn(sessionId)).status).toBe(403);
  await player.signUp();
  const fourth = await player.play(sessionId);
  expect(fourth.isEnding).toBe(false);
  const fifth = await player.play(sessionId);
  return { sessionId, fifth };
}

async function chatgptStory(userId: string, status: 'ready' | 'generating') {
  const [row] = await db
    .insert(storyTemplates)
    .values({
      origin: 'chatgpt',
      userId,
      status,
      content: status === 'ready' ? SEED_STORIES['soft-launch'] : undefined,
    })
    .returning({ id: storyTemplates.id });
  return row.id;
}

async function cleanUp() {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  if (guestIds.length) await db.delete(users).where(inArray(users.id, guestIds));
}

beforeEach(async () => {
  await Promise.allSettled(afterWork.splice(0));
  vi.clearAllMocks();
  await cleanUp();
});

afterAll(async () => {
  await Promise.allSettled(afterWork.splice(0));
  await cleanUp();
  const keys = await redis('test cleanup').keys('ratelimit:guest*');
  if (keys.length) await redis('test cleanup').del(...keys);
});

describe('the first story on build 55', () => {
  it('is replaced at its first break by a ready ChatGPT story, for good', async () => {
    const player = new Player('ready', 55);
    const { sessionId, fifth } = await toBeatFive(player);
    expect(fifth).toMatchObject({
      isEnding: false,
      episode: { number: 1, of: 4, endsHere: true },
    });
    await chatgptStory(player.id, 'ready');

    const view = await player.session(sessionId);
    expect(view.episodeBreak).toMatchObject({
      number: 1,
      of: 4,
      replaces: true,
      nextStatus: 'ready',
      next: { fromChatGPT: true, title: SEED_STORIES['soft-launch'].title },
    });

    // No "not now": the story doesn't go on.
    const refused = await player.turn(sessionId);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('NEXT_STORY_READY');

    const started = await nextRoute.POST(
      player.request('POST', `/api/v1/sessions/${sessionId}/next`, { how: 'begin_now' }),
      ctx({ sessionId })
    );
    expect(started.status).toBe(201);
    const newId: string = (await started.json()).session.id;
    expect(newId).not.toBe(sessionId);

    // The first story is dropped: never current again, and can't be written into.
    const [dropped] = await db
      .select()
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId));
    expect(dropped.droppedAt).not.toBeNull();
    expect(dropped.shelvedAt).toBeNull();
    expect((await player.world()).current?.sessionId).toBe(newId);
    const after = await player.turn(sessionId);
    expect(after.status).toBe(409);
    expect((await after.json()).error.code).toBe('STORY_NOT_CURRENT');

    // The ChatGPT story's first beat is free.
    const res = await player.turn(newId);
    expect(res.status).toBe(200);
    const { turn } = await res.json();
    const [row] = await db
      .select({ free: storyTurns.free })
      .from(storyTurns)
      .where(eq(storyTurns.id, turn.id));
    expect(row.free).toBe(true);
    expect((await player.world()).current?.sessionId).toBe(newId);
  });

  it('waits for a ChatGPT story being written, then offers it once written', async () => {
    const player = new Player('waits', 55);
    const { sessionId, fifth } = await toBeatFive(player);
    expect(fifth.episode).toMatchObject({ number: 1, endsHere: true });
    // Asked for in ChatGPT just now; not written yet.
    const pending = await chatgptStory(player.id, 'generating');

    expect((await player.session(sessionId)).episodeBreak).toMatchObject({
      replaces: true,
      next: null,
      nextStatus: 'preparing',
    });
    const waiting = await player.turn(sessionId);
    expect(waiting.status).toBe(409);
    expect(Number(waiting.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await waiting.json()).error.code).toBe('NEXT_STORY_READY');

    await db
      .update(storyTemplates)
      .set({ status: 'ready', content: SEED_STORIES['soft-launch'] })
      .where(eq(storyTemplates.id, pending));
    expect((await player.session(sessionId)).episodeBreak).toMatchObject({
      replaces: true,
      nextStatus: 'ready',
      next: { fromChatGPT: true },
    });
  });

  it('with no ChatGPT story, is a plain break and goes on to episode 2', async () => {
    const player = new Player('plain', 55);
    const { sessionId, fifth } = await toBeatFive(player);
    expect(fifth.episode).toMatchObject({ number: 1, endsHere: true });

    expect((await player.session(sessionId)).episodeBreak).toMatchObject({
      number: 1,
      of: 4,
      replaces: false,
      next: null,
      nextStatus: null,
    });
    const res = await player.turn(sessionId);
    expect(res.status).toBe(200);
    const { turn } = await res.json();
    expect(turn).toMatchObject({ isEnding: false, episode: { number: 2, of: 4, endsHere: false } });
  });
});

describe('what the replaced first story said about the reader', () => {
  /** A story of theirs made from ChatGPT, not offered (declined), to own a fact. */
  async function realLifeStoryline(userId: string) {
    const [template] = await db
      .insert(storyTemplates)
      .values({ origin: 'chatgpt', userId, status: 'declined', reason: 'too_thin' })
      .returning({ id: storyTemplates.id });
    const storyline = await storylinesService.createStoryline(userId, {
      title: 'the science fair',
      sourceSurface: 'imessage',
    });
    await db
      .update(storylines)
      .set({ templateId: template.id })
      .where(eq(storylines.id, storyline.id));
    return storyline.id;
  }

  /** Facts from the first story, from no story recorded, and from real life. */
  async function seedCanon(userId: string, firstStorylineId: string) {
    const real = await realLifeStoryline(userId);
    await db.delete(playerCanon).where(eq(playerCanon.userId, userId));
    await db.insert(playerCanon).values({
      userId,
      relationship: 'single',
      loveLifeStorylineId: firstStorylineId,
      home: 'lives with dad',
      homeStorylineId: null,
      schoolOrWork: 'shifts at a boba place',
      schoolOrWorkStorylineId: real,
    });
    return real;
  }

  async function replace(player: Player, sessionId: string) {
    await chatgptStory(player.id, 'ready');
    const started = await nextRoute.POST(
      player.request('POST', `/api/v1/sessions/${sessionId}/next`, { how: 'begin_now' }),
      ctx({ sessionId })
    );
    expect(started.status).toBe(201);
    const [row] = await db.select().from(playerCanon).where(eq(playerCanon.userId, player.id));
    return row;
  }

  async function firstStorylineOf(sessionId: string) {
    const [row] = await db
      .select({ storylineId: storylineSessions.storylineId })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId));
    return row.storylineId;
  }

  it('goes with it, with the facts no story was recorded for; real life stays', async () => {
    const player = new Player('canon_only', 55);
    const { sessionId } = await toBeatFive(player);
    const real = await seedCanon(player.id, await firstStorylineOf(sessionId));

    expect(await replace(player, sessionId)).toMatchObject({
      relationship: null,
      loveLifeStorylineId: null,
      home: null,
      schoolOrWork: 'shifts at a boba place',
      schoolOrWorkStorylineId: real,
    });
  });

  it('keeps the facts no story was recorded for when they have played other stories', async () => {
    const player = new Player('canon_merged', 55);
    const { sessionId } = await toBeatFive(player);
    // As an account a guest's first story merged into: an earlier story of its own.
    const earlier = await storylinesService.createStoryline(player.id, {
      title: 'an earlier story',
      sourceSurface: 'imessage',
    });
    await storylinesService.markStatus(player.id, earlier.id, 'ready');
    const earlierSession = await sessionsService.startSession(player.id, earlier.id);
    await db
      .update(storylineSessions)
      .set({ endedAt: new Date(Date.now() - 86_400_000) })
      .where(eq(storylineSessions.id, earlierSession.id));
    await seedCanon(player.id, await firstStorylineOf(sessionId));

    expect(await replace(player, sessionId)).toMatchObject({
      relationship: null,
      loveLifeStorylineId: null,
      home: 'lives with dad',
      schoolOrWork: 'shifts at a boba place',
    });
  });
});

describe('the first story on build 54', () => {
  it('ends at beat 5 as before, with no break', async () => {
    const player = new Player('old', 54);
    const { sessionId, fifth } = await toBeatFive(player);
    expect(fifth.isEnding).toBe(true);
    expect(fifth.episode ?? null).toBeNull();
    const view = await player.session(sessionId);
    expect(view.state).toBe('ended');
    expect(view.episodeBreak ?? null).toBeNull();
  });
});
