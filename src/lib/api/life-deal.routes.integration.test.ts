import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';

/**
 * Dealing a life (the life game, unit B1), through the real routes: dealt,
 * re-rolled twice and no more, started, as an account and as a guest; the
 * guest's deal and life moving with them at sign-up; and the build gate, with
 * an older build getting exactly today's game.
 *
 * Against a real database and the fake generator. Clerk is stubbed (guest
 * tokens are real), and the analytics sink is a list.
 */
const captured: Array<{ userId: string; event: { name: string; properties: unknown } }> = [];

const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake' } };
});
/** The Clerk user the stub says is signed in, for any request without a guest token. */
const signedIn = vi.hoisted(() => ({ clerkId: '' }));
vi.mock('@/lib/services/auth/auth.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/auth/auth.service')>();
  return {
    ...actual,
    requireClerkUserId: vi.fn(),
    clerkIdentity: vi.fn(),
    // A guest token is verified for real; anything else is the signed-in account.
    requireCurrentUser: async (request: Request) => {
      if (request.headers.get('authorization')) return actual.requireCurrentUser(request);
      const { getUserByClerkId } = await import('@/lib/services/users/users.reader');
      const { UnauthorizedError } = await import('@/lib/utils/errors');
      const user = await getUserByClerkId(signedIn.clerkId);
      if (!user) throw new UnauthorizedError();
      return user;
    },
  };
});
/**
 * Redis as the deal's single-flight sees it: real, missing (no client), or
 * failing every command. Real by default.
 */
const redisState = vi.hoisted(() => ({ mode: 'real' as 'real' | 'missing' | 'failing' }));
vi.mock('@/lib/redis/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/redis/client')>();
  return {
    ...actual,
    redis: (purpose: string) => {
      if (redisState.mode === 'missing') throw new Error(`REDIS_URL is not set, so ${purpose}.`);
      if (redisState.mode === 'failing') {
        return new Proxy(
          {},
          { get: () => () => Promise.reject(new Error('Connection is closed.')) }
        ) as never;
      }
      return actual.redis(purpose);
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
    trackAlias: async () => {},
  };
});

const { db } = await import('@/index');
const t = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const { getFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { lifeDealPrompt } = await import('@/lib/ai/prompts/life-deal.prompt');
const { fakeLifeWriting } = await import('@/lib/life/deal/fake');
const { lifeSheetSchema, REROLLS_PER_DEAL } = await import('@/lib/life/deal/sheet');
const { LIFE_DECISIONS } = await import('@/lib/life/stages');
const { ALLOWED_PROPERTY_KEYS } = await import('@/lib/analytics/events');
const { MIN_IOS_BUILD_FOR_LIVES } = await import('@/lib/api/client-version');
const { lifeInProgress, lockPlayer, DEAL_ATTEMPTS } =
  await import('@/lib/services/life/deal.service');
const { statsNow } = await import('@/lib/services/life/your-life.service');
const { localDate } = await import('@/lib/utils/local-time');
const { tabBalanceCents } = await import('@/lib/services/phone/tab.service');
const { STARTING_BALANCE_CENTS } = await import('@/lib/phone/tab/ledger');
const { startingBalanceCents } = await import('@/lib/life/deal/balance');

const { redis } = await import('@/lib/redis/client');

const dealRoute = await import('@/app/api/v1/life/deal/route');
const rerollRoute = await import('@/app/api/v1/life/deal/reroll/route');
const startRoute = await import('@/app/api/v1/life/deal/start/route');
const guestsRoute = await import('@/app/api/v1/guests/route');
const claimRoute = await import('@/app/api/v1/guests/claim/route');
const storyRoute = await import('@/app/api/v1/onboarding/story/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const worldRoute = await import('@/app/api/v1/world/route');

const CLERK_A = 'user_life_deal_a';
const CLERK_B = 'user_life_deal_b';
const CLERK_NEW = 'user_life_deal_new';
const CLERKS = [CLERK_A, CLERK_B, CLERK_NEW];

/** A build that plays lives, and the newest one out today, which doesn't. */
const LIFE_BUILD = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES})`;
const OLD_BUILD = 'ios/1.3 (61)';

const BASE = 'http://api.test';
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });
const guestIds: string[] = [];
let ipCounter = 0;

type Options = {
  token?: string;
  body?: unknown;
  build?: string | null;
  headers?: Record<string, string>;
};

function request(method: string, path: string, options: Options = {}): Request {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const build = options.build === undefined ? LIFE_BUILD : options.build;
  if (build) headers['x-bramble-client'] = build;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

const deal = (options?: Options) =>
  dealRoute.POST(request('POST', '/api/v1/life/deal', options), ctx({}));
/** What the app was showing: a deal's id and its `rerollsLeft`. */
type Seen = { id: string; rerollsLeft: number };
const NO_DEAL: Seen = { id: '7b0c3c0a-5d55-4f52-9b62-2f8f2b0f6f3e', rerollsLeft: 2 };
const seenBody = (seen: Seen) => ({ dealId: seen.id, rerollsLeft: seen.rerollsLeft });
const reroll = (seen: Seen, options?: Options) =>
  rerollRoute.POST(
    request('POST', '/api/v1/life/deal/reroll', { ...options, body: seenBody(seen) }),
    ctx({})
  );
const start = (seen: Seen, options?: Options) =>
  startRoute.POST(
    request('POST', '/api/v1/life/deal/start', { ...options, body: seenBody(seen) }),
    ctx({})
  );
const turn = (sessionId: string, options?: Options) =>
  turnRoute.POST(
    request('POST', `/api/v1/sessions/${sessionId}/turn`, options),
    ctx({ sessionId })
  );

/** Who the Clerk stub says is signed in, for every request without a guest token. */
function signInAs(clerkId: string) {
  signedIn.clerkId = clerkId;
  auth.requireClerkUserId.mockResolvedValue(clerkId);
  auth.clerkIdentity.mockResolvedValue({ email: `${clerkId}@life-deal.local`, verified: true });
}

async function makeAccount(clerkId: string): Promise<string> {
  const [row] = await db
    .insert(t.users)
    .values({ clerkId, email: `${clerkId}@life-deal.local` })
    .returning({ id: t.users.id });
  return row.id;
}

async function newGuest(): Promise<{ token: string; id: string }> {
  const res = await guestsRoute.POST(
    request('POST', '/api/v1/guests', {
      headers: { 'x-forwarded-for': `203.0.113.${(ipCounter++ % 250) + 1}` },
    })
  );
  expect(res.status).toBe(201);
  const body = await res.json();
  guestIds.push(body.user.id);
  return { token: body.token, id: body.user.id };
}

const claim = (guestToken: string) =>
  claimRoute.POST(
    request('POST', '/api/v1/guests/claim', {
      headers: { 'x-bramble-guest': guestToken },
      body: { method: 'apple' },
    })
  );

const only = (name: string) => captured.filter((c) => c.event.name === name);
const dealsOf = (userId: string) =>
  db.select().from(t.lifeDeals).where(eq(t.lifeDeals.userId, userId));
const barsOf = async (userId: string) =>
  (await db.select().from(t.playerLife).where(eq(t.playerLife.userId, userId)))[0];

/** Everything a deal's sheet could leak: checked against analytics and logs. */
function wordsOf(sheet: {
  name: string;
  hometown: { city: string };
  title: string;
  cast: { name: string }[];
}) {
  return [sheet.name, sheet.hometown.city, sheet.title, ...sheet.cast.map((m) => m.name)];
}

/**
 * Every model call for a sheet waits `ms` first, so two requests really do
 * overlap; `fail` makes the first one fail (the provider down) after waiting.
 */
function slowDeals(ms: number, options: { fail?: boolean } = {}) {
  const generator = getFakeGenerator();
  const run = generator.run.bind(generator);
  let first = true;
  vi.spyOn(generator, 'run').mockImplementation(async (...args: Parameters<typeof run>) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    if (options.fail && first) {
      first = false;
      throw new Error('provider down');
    }
    return run(...args);
  });
}

/** The single-flight keys, so no test starts behind another's lock. */
async function clearDealLocks() {
  const keys = await redis('tests').keys('life:deal:*');
  if (keys.length) await redis('tests').del(...keys);
}

async function cleanUp() {
  await Promise.allSettled(afterWork.splice(0));
  await db.delete(t.users).where(inArray(t.users.clerkId, CLERKS));
  if (guestIds.length) await db.delete(t.users).where(inArray(t.users.id, guestIds));
  guestIds.length = 0;
}

let accountA: string;

beforeAll(cleanUp);
afterAll(cleanUp);

beforeEach(async () => {
  await cleanUp();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  redisState.mode = 'real';
  await clearDealLocks();
  captured.length = 0;
  // Any fixture a test replaced is put back.
  registerFixtures(getFakeGenerator());
  getFakeGenerator().calls.length = 0;
  accountA = await makeAccount(CLERK_A);
  signInAs(CLERK_A);
});

describe('POST /api/v1/life/deal', () => {
  it('deals a life: the whole sheet, bars as cells, two re-rolls left', async () => {
    const res = await deal();
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await res.json();

    expect(Object.keys(body)).toEqual(['deal']);
    expect(body.deal.rerollsLeft).toBe(REROLLS_PER_DEAL);
    const sheet = body.deal.sheet;
    expect(Object.keys(sheet).sort()).toEqual(
      [
        'ambition',
        'bars',
        'cast',
        'family',
        'gender',
        'gift',
        'hometown',
        'money',
        'name',
        'premise',
        'pronouns',
        'rarity',
        'stages',
        'title',
        'twist',
      ].sort()
    );
    expect(['common', 'rare', 'legendary']).toContain(sheet.rarity);
    expect(sheet.hometown).toEqual({ city: expect.any(String), state: expect.any(String) });
    expect(sheet.cast.length).toBeGreaterThanOrEqual(4);
    expect(sheet.cast.length).toBeLessThanOrEqual(6);
    expect(sheet.stages.map((s: { stage: number }) => s.stage)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(sheet.stages[0]).toMatchObject({ fromAge: 16, toAge: 17 });
    expect(sheet.stages[5]).toMatchObject({ fromAge: 65, toAge: null });
    // Cells, never the 0–100 numbers; no ingredient ids.
    expect(Object.keys(sheet.bars).sort()).toEqual(['happiness', 'health', 'money', 'reputation']);
    for (const cells of Object.values<number>(sheet.bars)) {
      expect(Number.isInteger(cells)).toBe(true);
      expect(cells).toBeGreaterThanOrEqual(0);
      expect(cells).toBeLessThanOrEqual(10);
    }
    // No spoilers: a tease in the twist's place, and no stage hook.
    expect(sheet.twist).toEqual({ tease: expect.any(String) });
    for (const stage of sheet.stages) {
      expect(Object.keys(stage).sort()).toEqual(['fromAge', 'stage', 'toAge']);
    }

    // Stored as a valid sheet, with the draw's seed, on the one open deal.
    const [row] = await dealsOf(accountA);
    expect(row.id).toBe(body.deal.id);
    expect(lifeSheetSchema.safeParse(row.sheet).success).toBe(true);
    expect(row).toMatchObject({ rerollsUsed: 0, startedAt: null, storylineId: null });
    expect(row.seen).toContain(sheet.name);

    // The stored sheet has the twist and the hooks, for the writer; the response has neither.
    const kept = lifeSheetSchema.parse(row.sheet);
    const sent = JSON.stringify(body);
    expect(kept.twist.tease).toBe(sheet.twist.tease);
    expect(sent).not.toContain(kept.twist.label);
    expect(sent).not.toContain(kept.twist.text);
    for (const { hook } of kept.stageHooks) expect(sent).not.toContain(hook);
    // Nobody is dealt as a crush: two classmates, one of each gender.
    const relationships = kept.cast.map((m) => m.relationship);
    expect(relationships).not.toContain('crush');
    expect(relationships.filter((r) => r === 'classmate')).toHaveLength(2);

    // One model call, and nothing of the player's in it.
    const calls = getFakeGenerator().calls;
    expect(calls.map((c) => c.promptName)).toEqual(['life.deal']);
    expect(calls[0].prompt).not.toContain('life-deal.local');
  });

  it('returns the same deal when asked again, with no second model call', async () => {
    const first = await (await deal()).json();
    const again = await deal();
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect(await dealsOf(accountA)).toHaveLength(1);
    expect(getFakeGenerator().calls).toHaveLength(1);
    expect(only('life_dealt')).toHaveLength(1);
  });

  it('keeps one deal when two requests race', async () => {
    const [a, b] = await Promise.all([deal(), deal()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect((await a.json()).deal.id).toBe((await b.json()).deal.id);
    expect(await dealsOf(accountA)).toHaveLength(1);
    expect(only('life_dealt')).toHaveLength(1);
  });

  it('writes one sheet when two requests overlap: the second waits for the first', async () => {
    slowDeals(800);
    const [a, b] = await Promise.all([deal(), deal()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const [one, two] = [(await a.json()).deal, (await b.json()).deal];
    expect(one).toEqual(two);
    // One model call between them, and the lock let go after it.
    expect(getFakeGenerator().calls.map((c) => c.promptName)).toEqual(['life.deal']);
    expect(await dealsOf(accountA)).toHaveLength(1);
    expect(only('life_dealt')).toHaveLength(1);
    expect(await redis('tests').exists(`life:deal:${accountA}`)).toBe(0);
  });

  it('deals for the waiter when the first request fails', async () => {
    slowDeals(800, { fail: true });
    const [a, b] = await Promise.all([deal(), deal()]);
    expect([a.status, b.status].sort()).toEqual([201, 500]);
    const dealt = [a, b].find((res) => res.status === 201)!;
    const [row] = await dealsOf(accountA);
    expect((await dealt.json()).deal.id).toBe(row.id);
    // The failed call and the waiter's own.
    expect(getFakeGenerator().calls).toHaveLength(1);
    expect(vi.mocked(getFakeGenerator().run)).toHaveBeenCalledTimes(2);
    expect(only('life_dealt')).toHaveLength(1);
    expect(await redis('tests').exists(`life:deal:${accountA}`)).toBe(0);
  });

  it.each(['missing', 'failing'] as const)(
    'deals as before with Redis %s: both pay, one deal is kept',
    async (mode) => {
      redisState.mode = mode;
      slowDeals(300);
      const [a, b] = await Promise.all([deal(), deal()]);
      expect([a.status, b.status].sort()).toEqual([200, 201]);
      expect((await a.json()).deal.id).toBe((await b.json()).deal.id);
      // No single-flight without Redis: each request wrote its own sheet.
      expect(getFakeGenerator().calls).toHaveLength(2);
      expect(await dealsOf(accountA)).toHaveLength(1);
      expect(only('life_dealt')).toHaveLength(1);
    }
  );

  it('keeps nothing when the writing does not cover the draw', async () => {
    getFakeGenerator().register(lifeDealPrompt, ({ vars }) => {
      const writing = fakeLifeWriting(vars.draw);
      return { ...writing, cast: writing.cast.slice(1) };
    });
    const res = await deal();
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe('GENERATION_UNUSABLE');
    // Dealt again from a new seed each time, then given up on.
    expect(getFakeGenerator().calls).toHaveLength(DEAL_ATTEMPTS);
    expect(await dealsOf(accountA)).toHaveLength(0);
    expect(captured).toHaveLength(0);
  });
});

describe('POST /api/v1/life/deal/reroll', () => {
  it('deals again twice, never repeating what was shown, then refuses', async () => {
    const first = (await (await deal()).json()).deal;
    const [stored] = await dealsOf(accountA);
    const shown = new Set(stored.seen);

    const second = await reroll(first);
    expect(second.status).toBe(200);
    const two = (await second.json()).deal;
    expect(two.id).toBe(first.id);
    expect(two.rerollsLeft).toBe(1);
    expect(two.sheet.name).not.toBe(first.sheet.name);
    const [afterOne] = await dealsOf(accountA);
    expect(afterOne.rerollsUsed).toBe(1);
    // Nothing dealt this time had been shown before.
    const fresh = afterOne.seen.filter((id) => !shown.has(id));
    expect(fresh).toHaveLength(7);
    expect(afterOne.sheet.twist.id).not.toBe(stored.sheet.twist.id);
    expect(afterOne.sheet.hometown.id).not.toBe(stored.sheet.hometown.id);

    const three = (await (await reroll(two)).json()).deal;
    expect(three.rerollsLeft).toBe(0);
    expect(new Set([first.sheet.name, two.sheet.name, three.sheet.name]).size).toBe(3);

    const refused = await reroll(three);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('NO_REROLLS_LEFT');
    // The refusal dealt nothing and changed nothing.
    expect(getFakeGenerator().calls).toHaveLength(3);
    const [afterAll] = await dealsOf(accountA);
    expect(afterAll.rerollsUsed).toBe(2);
    expect(afterAll.sheet.name).toBe(three.sheet.name);
    // The deal on offer is still the last one dealt.
    expect((await (await deal()).json()).deal).toEqual(three);

    expect(only('life_rerolled').map((c) => c.event.properties)).toEqual([
      { rarity: two.sheet.rarity, rerolls_used: 1, guest: false },
      { rarity: three.sheet.rarity, rerolls_used: 2, guest: false },
    ]);
  });

  it('reads the deal id in capitals, as the iPhone sends it', async () => {
    // Swift's UUID encodes upper-case; Postgres hands ids back lower-case.
    const shown = (await (await deal()).json()).deal;
    const upper = { ...shown, id: shown.id.toUpperCase() };
    const again = await reroll(upper);
    expect(again.status).toBe(200);
    const next = (await again.json()).deal;
    expect(next.id).toBe(shown.id);
    expect(next.rerollsLeft).toBe(1);
    expect(next.sheet.name).not.toBe(shown.sheet.name);

    const started = await start({ ...next, id: next.id.toUpperCase() });
    expect(started.status).toBe(201);
  });

  it('uses one re-roll when it is tapped twice at once', async () => {
    const shown = (await (await deal()).json()).deal;
    const [a, b] = await Promise.all([reroll(shown), reroll(shown)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const [row] = await dealsOf(accountA);
    expect(row.rerollsUsed).toBe(1);
    expect((await a.json()).deal.rerollsLeft).toBe(1);
    expect((await b.json()).deal.rerollsLeft).toBe(1);
    expect(only('life_rerolled')).toHaveLength(1);
  });

  it('writes one sheet when two re-rolls overlap, and both get the new life', async () => {
    const shown = (await (await deal()).json()).deal;
    getFakeGenerator().calls.length = 0;
    slowDeals(800);
    const [a, b] = await Promise.all([reroll(shown), reroll(shown)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const [one, two] = [(await a.json()).deal, (await b.json()).deal];
    expect(one).toEqual(two);
    expect(one.rerollsLeft).toBe(1);
    expect(one.sheet.name).not.toBe(shown.sheet.name);
    expect(getFakeGenerator().calls.map((c) => c.promptName)).toEqual(['life.deal']);
    const [row] = await dealsOf(accountA);
    expect(row.rerollsUsed).toBe(1);
    expect(only('life_rerolled')).toHaveLength(1);
    expect(await redis('tests').exists(`life:deal:${accountA}`)).toBe(0);
  });

  it('is a 404 with no deal to re-roll', async () => {
    const res = await reroll(NO_DEAL);
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
    expect(getFakeGenerator().calls).toHaveLength(0);
  });
});

describe('POST /api/v1/life/deal/start', () => {
  it('starts the life: storyline, session, cast, clock and bars, and returns the session', async () => {
    const dealt = (await (await deal()).json()).deal;
    const res = await start(dealt, { headers: { 'x-bramble-timezone': 'America/Chicago' } });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['life', 'session']);
    // Starting a life reveals no more of it than the deal did.
    const secret = lifeSheetSchema.parse((await dealsOf(accountA))[0].sheet);
    expect(JSON.stringify(body)).not.toContain(secret.twist.label);
    expect(JSON.stringify(body)).not.toContain(secret.twist.text);
    for (const { hook } of secret.stageHooks) expect(JSON.stringify(body)).not.toContain(hook);

    // The session, as starting any playthrough returns it: nothing written yet.
    expect(body.session).toMatchObject({
      state: 'awaiting_turn',
      turn: null,
      turnsAnswered: 0,
      history: [],
      episodeBreak: null,
    });
    expect(body.life).toMatchObject({
      sessionId: body.session.id,
      storylineId: body.session.storylineId,
      age: 16,
      stage: 1,
      date: localDate(new Date(), 'America/Chicago'),
      sheet: dealt.sheet,
      bars: dealt.sheet.bars,
    });

    const [stored] = await dealsOf(accountA);
    const sheet = lifeSheetSchema.parse(stored.sheet);
    expect(stored.startedAt).toBeInstanceOf(Date);
    expect(stored.storylineId).toBe(body.life.storylineId);

    // A storyline with a sheet is a life.
    const [storyline] = await db
      .select()
      .from(t.storylines)
      .where(eq(t.storylines.id, body.life.storylineId));
    expect(storyline).toMatchObject({
      userId: accountA,
      status: 'ready',
      title: sheet.title,
      targetBeats: LIFE_DECISIONS,
      templateId: null,
      openingId: null,
    });
    expect(storyline.lifeSheet).toEqual(sheet);

    const [session] = await db
      .select()
      .from(t.storylineSessions)
      .where(eq(t.storylineSessions.id, body.session.id));
    expect(session).toMatchObject({ age: 16, stage: 1, episodic: false, playheadOrder: 1000 });
    expect(session.lifeDate).toBe(localDate(new Date(), 'America/Chicago'));

    // "You" and the cast: the player's own person, and a new person each.
    const cast = await db
      .select({
        role: t.characters.role,
        description: t.characters.description,
        name: t.persons.name,
        pronouns: t.persons.pronouns,
        isSelf: t.persons.isSelf,
        owner: t.persons.userId,
      })
      .from(t.characters)
      .innerJoin(t.persons, eq(t.persons.id, t.characters.personId))
      .where(eq(t.characters.storylineId, storyline.id));
    expect(cast).toHaveLength(sheet.cast.length + 1);
    expect(cast.every((c) => c.owner === accountA)).toBe(true);
    expect(cast.filter((c) => c.isSelf).map((c) => c.role)).toEqual(['protagonist']);
    for (const member of sheet.cast) {
      expect(cast).toContainEqual({
        role: member.relationship === 'rival' ? 'antagonist' : 'supporting',
        description: member.description,
        name: member.name,
        pronouns: member.pronouns,
        isSelf: false,
        owner: accountA,
      });
    }
    const relationships = await db
      .select({ type: t.personRelationships.relationshipType })
      .from(t.personRelationships)
      .where(eq(t.personRelationships.userId, accountA));
    expect(relationships.map((r) => r.type).sort()).toEqual(
      sheet.cast.map((m) => m.relationship).sort()
    );
    // Everyone has been met: they are all in the beat the life starts from.
    const participants = await db
      .select({ id: t.eventParticipants.characterId })
      .from(t.eventParticipants)
      .innerJoin(t.events, eq(t.events.id, t.eventParticipants.eventId))
      .where(eq(t.events.storylineId, storyline.id));
    expect(participants).toHaveLength(sheet.cast.length + 1);

    // The four bars, from the sheet; the story game's two at the middle.
    expect(await barsOf(accountA)).toMatchObject({
      ...sheet.bars,
      mood: 50,
      social: 50,
      source: 'deal',
    });

    expect(only('life_started').map((c) => c.event.properties)).toEqual([
      { rarity: sheet.rarity, rerolls_used: 0, guest: false },
    ]);
    expect(await lifeInProgress(accountA)).toEqual({
      sessionId: body.session.id,
      storylineId: storyline.id,
    });
  });

  it('answers a repeated start with the same life, and starts nothing twice', async () => {
    const dealt = (await (await deal()).json()).deal;
    const first = await (await start(dealt)).json();
    const again = await start(dealt);
    expect(again.status).toBe(200);
    const second = await again.json();
    expect(second.session.id).toBe(first.session.id);
    expect(second.life).toEqual(first.life);
    expect(
      await db.select().from(t.storylines).where(eq(t.storylines.userId, accountA))
    ).toHaveLength(1);
    expect(only('life_started')).toHaveLength(1);
  });

  it('refuses another life while one is in progress: no deal, no re-roll, no start', async () => {
    const dealt = (await (await deal()).json()).deal;
    await start(dealt);
    getFakeGenerator().calls.length = 0;

    const another = await deal();
    expect(another.status).toBe(409);
    expect((await another.json()).error.code).toBe('LIFE_IN_PROGRESS');
    expect((await reroll(dealt)).status).toBe(404);
    // A second open deal, however it came to be, cannot be started over a life.
    const [stray] = await db
      .insert(t.lifeDeals)
      .values({ userId: accountA, sheet: (await dealsOf(accountA))[0].sheet, seed: 1 })
      .returning({ id: t.lifeDeals.id });
    const refused = await start({ id: stray.id, rerollsLeft: 2 });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('LIFE_IN_PROGRESS');

    expect(getFakeGenerator().calls).toHaveLength(0);
    expect(
      await db.select().from(t.storylines).where(eq(t.storylines.userId, accountA))
    ).toHaveLength(1);
  });

  it("is a 404 for a deal that isn't there or isn't theirs, and a 400 without one", async () => {
    const dealt = (await (await deal()).json()).deal;
    await makeAccount(CLERK_B);
    signInAs(CLERK_B);
    const notTheirs = await start(dealt);
    expect(notTheirs.status).toBe(404);
    expect((await start(NO_DEAL)).status).toBe(404);
    const noBody = await startRoute.POST(request('POST', '/api/v1/life/deal/start'), ctx({}));
    expect(noBody.status).toBe(400);
    expect(await db.select().from(t.storylines).where(isNotNull(t.storylines.lifeSheet))).toEqual(
      []
    );
  });

  it("leaves the story game's mood and social as they were, and sets the four bars", async () => {
    await db
      .insert(t.playerLife)
      .values({ userId: accountA, mood: 31, social: 77, source: 'consequence' });
    const before = await barsOf(accountA);
    const dealt = (await (await deal()).json()).deal;
    await start(dealt);
    const after = await barsOf(accountA);
    expect(after).toMatchObject({
      mood: 31,
      social: 77,
      source: 'consequence',
      settledAt: before.settledAt,
    });
    const [stored] = await dealsOf(accountA);
    expect(after).toMatchObject(stored.sheet.bars);
  });

  it('starts on the UTC date when nothing says where the player is', async () => {
    const dealt = (await (await deal()).json()).deal;
    const body = await (await start(dealt)).json();
    expect(body.life.date).toBe(localDate(new Date(), 'UTC'));
  });
});

/** How many lives the player is living, and how many deals they have open: one and one at most. */
async function livesAndDeals(userId: string) {
  const lives = await db
    .select({ id: t.storylineSessions.id })
    .from(t.storylineSessions)
    .innerJoin(t.storylines, eq(t.storylines.id, t.storylineSessions.storylineId))
    .where(
      and(
        eq(t.storylineSessions.userId, userId),
        isNotNull(t.storylines.lifeSheet),
        isNull(t.storylineSessions.endedAt),
        isNull(t.storylineSessions.droppedAt)
      )
    );
  const open = (await dealsOf(userId)).filter((d) => d.startedAt === null);
  return { lives: lives.length, open: open.length };
}

/** The life game back to nothing for a player, between rounds of a race. */
async function forgetLives(userId: string) {
  await db.delete(t.lifeDeals).where(eq(t.lifeDeals.userId, userId));
  await db.delete(t.storylines).where(eq(t.storylines.userId, userId));
  await db.delete(t.playerLife).where(eq(t.playerLife.userId, userId));
}

describe('the life the player saw is the life that starts', () => {
  it('refuses to start, or re-roll, a life a re-roll has replaced', async () => {
    const first = (await (await deal()).json()).deal;
    const second = (await (await reroll(first)).json()).deal;
    expect(second.id).toBe(first.id);

    // The app still showing the first life: nothing starts, nothing is used.
    const stale = await start(first);
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('DEAL_CHANGED');
    const staleReroll = await reroll(first);
    expect(staleReroll.status).toBe(409);
    expect((await staleReroll.json()).error.code).toBe('DEAL_CHANGED');
    expect(await livesAndDeals(accountA)).toEqual({ lives: 0, open: 1 });
    expect((await dealsOf(accountA))[0].rerollsUsed).toBe(1);
    expect(getFakeGenerator().calls).toHaveLength(2);
    expect(only('life_started')).toHaveLength(0);

    // Reading the deal again gives the life it is now, which starts.
    const now = (await (await deal()).json()).deal;
    expect(now).toEqual(second);
    const started = await start(now);
    expect(started.status).toBe(201);
    expect((await started.json()).life.sheet).toEqual(second.sheet);
    // A repeat of that start is still answered with the same life.
    expect((await start(now)).status).toBe(200);
  });

  it('needs the re-rolls left, as a whole number the deal could have', async () => {
    const dealt = (await (await deal()).json()).deal;
    for (const body of [
      { dealId: dealt.id },
      { dealId: dealt.id, rerollsLeft: 3 },
      { dealId: dealt.id, rerollsLeft: -1 },
      { dealId: dealt.id, rerollsLeft: '2' },
    ]) {
      for (const [route, path] of [
        [startRoute, '/api/v1/life/deal/start'],
        [rerollRoute, '/api/v1/life/deal/reroll'],
      ] as const) {
        const res = await route.POST(request('POST', path, { body }), ctx({}));
        expect(res.status).toBe(400);
      }
    }
    expect(await livesAndDeals(accountA)).toEqual({ lives: 0, open: 1 });
    expect((await dealsOf(accountA))[0].rerollsUsed).toBe(0);
  });

  it('never starts a life the player did not see when a re-roll races the start', async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < 8; round++) {
      await forgetLives(accountA);
      const shown = (await (await deal()).json()).deal;
      const [rerolled, started] = await Promise.all([reroll(shown), start(shown)]);
      outcomes.add(`${rerolled.status}/${started.status}`);

      if (started.status === 201) {
        // The start won: it is the life that was on screen, and the re-roll found no open deal.
        expect((await started.json()).life.sheet).toEqual(shown.sheet);
        expect(rerolled.status).toBe(404);
        expect(await livesAndDeals(accountA)).toEqual({ lives: 1, open: 0 });
      } else {
        // The re-roll won: nothing started, and the app is told the deal changed.
        expect(rerolled.status).toBe(200);
        expect(started.status).toBe(409);
        expect((await started.json()).error.code).toBe('DEAL_CHANGED');
        expect(await livesAndDeals(accountA)).toEqual({ lives: 0, open: 1 });
      }
      const sheets = await db
        .select({ sheet: t.storylines.lifeSheet })
        .from(t.storylines)
        .where(and(eq(t.storylines.userId, accountA), isNotNull(t.storylines.lifeSheet)));
      for (const { sheet } of sheets) expect(sheet!.name).toBe(shown.sheet.name);
    }
    expect([...outcomes].every((o) => o === '404/201' || o === '200/409')).toBe(true);
  });
});

describe('an open deal this build cannot read', () => {
  it('is dealt over, never a dead end', async () => {
    const [broken] = await db
      .insert(t.lifeDeals)
      .values({ userId: accountA, sheet: { version: 99 } as never, seed: 1, rerollsUsed: 1 })
      .returning({ id: t.lifeDeals.id });

    // It can't be started or re-rolled: to the app it isn't there.
    expect((await start({ id: broken.id, rerollsLeft: 1 })).status).toBe(404);
    expect((await reroll({ id: broken.id, rerollsLeft: 1 })).status).toBe(404);

    const res = await deal();
    expect(res.status).toBe(201);
    const fresh = (await res.json()).deal;
    expect(fresh.id).not.toBe(broken.id);
    expect(fresh.rerollsLeft).toBe(REROLLS_PER_DEAL);
    expect((await dealsOf(accountA)).map((d) => d.id)).toEqual([fresh.id]);
    // And from here it is an ordinary deal.
    expect((await deal()).status).toBe(200);
    expect((await start(fresh)).status).toBe(201);
  });
});

describe('"your life" and a dealt life', () => {
  it('does not invent a mood or social standing for a player who had none', async () => {
    expect(await statsNow(accountA)).toBeNull();
    const dealt = (await (await deal()).json()).deal;
    await start(dealt);
    // The four bars are set, and the story game's scales still read as never settled.
    expect(await barsOf(accountA)).toMatchObject({ source: 'deal', happiness: expect.any(Number) });
    expect(await statsNow(accountA)).toBeNull();
  });
});

describe("the life's bank account (tab)", () => {
  it("opens at what the sheet dealt, apart from the story game's account", async () => {
    // Before a life, and for anyone not living one: the story game's account.
    expect(await tabBalanceCents(accountA)).toBe(STARTING_BALANCE_CENTS);
    const other = await makeAccount(CLERK_B);

    const dealt = (await (await deal()).json()).deal;
    // A deal on offer has opened nothing yet.
    expect(await tabBalanceCents(accountA)).toBe(STARTING_BALANCE_CENTS);
    const { life } = await (await start(dealt)).json();

    const [stored] = await dealsOf(accountA);
    const sheet = lifeSheetSchema.parse(stored.sheet);
    expect(await tabBalanceCents(accountA)).toBe(sheet.startingBalanceCents);
    expect(await tabBalanceCents(other)).toBe(STARTING_BALANCE_CENTS);
    // It follows the money dealt: inside what the mapping gives that bar.
    expect(sheet.startingBalanceCents).toBeGreaterThanOrEqual(
      startingBalanceCents(sheet.money, sheet.bars.money, 0)
    );
    expect(sheet.startingBalanceCents).toBeLessThanOrEqual(
      startingBalanceCents(sheet.money, sheet.bars.money, 0.9999)
    );
    // The number stays on the server until tab shows it.
    expect(JSON.stringify(dealt)).not.toContain('startingBalance');
    expect(JSON.stringify(life)).not.toContain('startingBalance');

    // The life over (or put away), tab is the story game's account again.
    await db
      .update(t.storylineSessions)
      .set({ endedAt: new Date() })
      .where(eq(t.storylineSessions.id, life.sessionId));
    expect(await tabBalanceCents(accountA)).toBe(STARTING_BALANCE_CENTS);
  });
});

describe('a life session and POST .../turn', () => {
  it("writes the life's first situation, by the life's own writer (played in life-play.routes)", async () => {
    const dealt = (await (await deal()).json()).deal;
    const { session } = await (await start(dealt)).json();
    getFakeGenerator().calls.length = 0;

    const res = await turn(session.id);
    expect(res.status).toBe(200);
    expect((await res.json()).turn).toMatchObject({ age: 16 });
    await Promise.allSettled(afterWork.splice(0));
    expect(getFakeGenerator().calls.map((c) => c.promptName)).toEqual(['life.turn']);
  });
});

describe('a guest', () => {
  it('is dealt a life, re-rolls it and starts it, before signing up', async () => {
    const guest = await newGuest();
    const dealt = await deal({ token: guest.token });
    expect(dealt.status).toBe(201);
    const rerolled = await reroll((await dealt.json()).deal, { token: guest.token });
    expect(rerolled.status).toBe(200);
    const { deal: onOffer } = await rerolled.json();
    expect(onOffer.rerollsLeft).toBe(1);

    const started = await start(onOffer, { token: guest.token });
    expect(started.status).toBe(201);
    const body = await started.json();
    expect(body.life).toMatchObject({ age: 16, stage: 1, sheet: onOffer.sheet });
    expect(await barsOf(guest.id)).toMatchObject({ source: 'deal' });

    expect(captured.map((c) => [c.userId, c.event.name, c.event.properties])).toEqual([
      [guest.id, 'life_dealt', expect.objectContaining({ guest: true, rerolls_used: 0 })],
      [guest.id, 'life_rerolled', expect.objectContaining({ guest: true, rerolls_used: 1 })],
      [guest.id, 'life_started', expect.objectContaining({ guest: true, rerolls_used: 1 })],
    ]);
  });

  it('keeps their deal and their life when they sign up as a new account', async () => {
    const guest = await newGuest();
    const dealt = (await (await deal({ token: guest.token })).json()).deal;
    signInAs(CLERK_NEW);
    expect((await claim(guest.token)).status).toBe(200);

    // The guest's row became the account, so the deal is still theirs.
    const sameDeal = await deal();
    expect(sameDeal.status).toBe(200);
    expect((await sameDeal.json()).deal).toEqual(dealt);
    const started = await start(dealt);
    expect(started.status).toBe(201);
    expect((await started.json()).life.sheet).toEqual(dealt.sheet);
  });

  it('moves an unstarted deal into an account that already existed', async () => {
    const guest = await newGuest();
    const dealt = (await (await deal({ token: guest.token })).json()).deal;
    // The account had an older deal of its own: the one on the phone in hand wins.
    const older = (await (await deal()).json()).deal;
    expect(older.id).not.toBe(dealt.id);

    const res = await claim(guest.token);
    expect(await res.json()).toEqual({ merged: true, user: { id: accountA } });

    expect(await dealsOf(guest.id)).toHaveLength(0);
    const mine = await dealsOf(accountA);
    expect(mine.map((d) => d.id)).toEqual([dealt.id]);
    expect((await (await deal()).json()).deal).toEqual(dealt);
  });

  it('moves a started life into an account without one, with its four bars', async () => {
    await db
      .insert(t.playerLife)
      .values({ userId: accountA, mood: 20, social: 80, source: 'consequence' });
    // An open deal of the account's own goes: a life is now in progress.
    await deal();

    const guest = await newGuest();
    const dealt = (await (await deal({ token: guest.token })).json()).deal;
    const life = (await (await start(dealt, { token: guest.token })).json()).life;
    const guestBars = await barsOf(guest.id);

    expect((await claim(guest.token)).status).toBe(200);

    expect(await lifeInProgress(accountA)).toEqual({
      sessionId: life.sessionId,
      storylineId: life.storylineId,
    });
    // One row: the account's own mood and social, the life's four bars.
    const rows = await db.select().from(t.playerLife).where(eq(t.playerLife.userId, accountA));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      mood: 20,
      social: 80,
      happiness: guestBars.happiness,
      health: guestBars.health,
      money: guestBars.money,
      reputation: guestBars.reputation,
    });
    // No open deal is left beside a life in progress.
    const deals = await dealsOf(accountA);
    expect(deals.map((d) => [d.id, d.startedAt !== null])).toEqual([[dealt.id, true]]);
    // "You" in the life is the account's one self person.
    const selves = await db
      .select({ id: t.persons.id })
      .from(t.persons)
      .where(and(eq(t.persons.userId, accountA), eq(t.persons.isSelf, true)));
    expect(selves).toHaveLength(1);
    const [protagonist] = await db
      .select({ personId: t.characters.personId })
      .from(t.characters)
      .where(
        and(eq(t.characters.storylineId, life.storylineId), eq(t.characters.role, 'protagonist'))
      );
    expect(protagonist.personId).toBe(selves[0].id);
    // And the account still can't be dealt another.
    expect((await deal()).status).toBe(409);
  });

  it("waits for the account's own dealing and starting, and they for it", async () => {
    const guest = await newGuest();
    await deal({ token: guest.token });

    // The account is part way through starting a life (its row is locked).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const starting = db.transaction(async (tx) => {
      await lockPlayer(tx, accountA);
      locked();
      await held;
    });
    await isLocked;

    let claimed = false;
    const claiming = claim(guest.token).then((res) => {
      claimed = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(claimed).toBe(false);

    release();
    await starting;
    expect((await claiming).status).toBe(200);
    expect(await livesAndDeals(accountA)).toEqual({ lives: 0, open: 1 });
  });

  it('leaves one life and one open deal at most when a claim races the account', async () => {
    for (let round = 0; round < 6; round++) {
      await forgetLives(accountA);
      // The guest is living a life; the account is about to start its own.
      const guest = await newGuest();
      const theirs = (await (await deal({ token: guest.token })).json()).deal;
      expect((await start(theirs, { token: guest.token })).status).toBe(201);
      const own = (await (await deal()).json()).deal;

      const [claimedRes, startedRes] = await Promise.all([claim(guest.token), start(own)]);
      expect(claimedRes.status).toBe(200);
      // The start either came first (201) or found the guest's life already the account's.
      expect([201, 404, 409]).toContain(startedRes.status);
      expect(await livesAndDeals(accountA)).toEqual({ lives: 1, open: 0 });
    }

    for (let round = 0; round < 6; round++) {
      await forgetLives(accountA);
      // Both have nothing but a deal coming: the guest's is open, the account asks for one.
      const guest = await newGuest();
      await deal({ token: guest.token });
      const [claimedRes, dealtRes] = await Promise.all([claim(guest.token), deal()]);
      expect(claimedRes.status).toBe(200);
      expect([200, 201]).toContain(dealtRes.status);
      expect(await livesAndDeals(accountA)).toEqual({ lives: 0, open: 1 });
    }
  });

  it("keeps the account's own life when it is already living one", async () => {
    const own = (await (await deal()).json()).deal;
    const ownLife = (await (await start(own)).json()).life;
    const ownBars = await barsOf(accountA);

    const guest = await newGuest();
    const dealt = (await (await deal({ token: guest.token })).json()).deal;
    const guestLife = (await (await start(dealt, { token: guest.token })).json()).life;
    const second = await newGuest();
    await deal({ token: second.token });

    expect((await claim(guest.token)).status).toBe(200);
    expect((await claim(second.token)).status).toBe(200);

    // The account's life is the one in progress, with its own bars.
    expect(await lifeInProgress(accountA)).toEqual({
      sessionId: ownLife.sessionId,
      storylineId: ownLife.storylineId,
    });
    expect(await barsOf(accountA)).toMatchObject({
      happiness: ownBars.happiness,
      health: ownBars.health,
      money: ownBars.money,
      reputation: ownBars.reputation,
    });
    // The guest's life moved with them but is put away; the other guest's open deal is gone.
    const [putAway] = await db
      .select()
      .from(t.storylineSessions)
      .where(eq(t.storylineSessions.id, guestLife.sessionId));
    expect(putAway.userId).toBe(accountA);
    expect(putAway.droppedAt).toBeInstanceOf(Date);
    expect((await dealsOf(accountA)).every((d) => d.startedAt !== null)).toBe(true);
  });
});

describe('the build gate', () => {
  it.each([
    ['the newest build out today', OLD_BUILD],
    ['the build just under the gate', `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES - 1})`],
    ['a request that does not say what it is', null],
    ['the Mac', 'macos/1.0 (999)'],
  ])('does not serve lives to %s', async (_name, build) => {
    const guest = await newGuest();
    for (const options of [{ build }, { build, token: guest.token }]) {
      const responses = [
        await deal(options),
        await reroll(NO_DEAL, options),
        await start(NO_DEAL, options),
      ];
      for (const res of responses) {
        // The Mac is refused as every Mac request is; everyone else gets a 404.
        expect(res.status).toBe(build?.startsWith('macos') ? 426 : 404);
        if (res.status === 404) expect((await res.json()).error.code).toBe('NOT_FOUND');
      }
    }
    expect(getFakeGenerator().calls).toHaveLength(0);
    expect(await dealsOf(accountA)).toHaveLength(0);
    expect(await dealsOf(guest.id)).toHaveLength(0);
    expect(captured).toHaveLength(0);
  });

  it("gives an older build today's game: the first story, its beats and its world, and no life", async () => {
    const old = { build: OLD_BUILD };
    const guest = await newGuest();
    const named = await storyRoute.POST(
      request('POST', '/api/v1/onboarding/story', {
        ...old,
        token: guest.token,
        body: { openingId: 'are_you_up', relationship: 'ex', name: 'Jordan', pronouns: 'she' },
      }),
      ctx({})
    );
    expect(named.status).toBe(201);
    const { story } = await named.json();
    expect(story.turn.surfaces[0].type).toBe('imessage_notifications');

    // The scripted beat is open, and asking for the turn returns it, as ever.
    const open = await turn(story.sessionId, { ...old, token: guest.token });
    expect(open.status).toBe(200);
    expect((await open.json()).turn.id).toBe(story.turn.id);

    const read = await sessionRoute.GET(
      request('GET', `/api/v1/sessions/${story.sessionId}`, { ...old, token: guest.token }),
      ctx({ sessionId: story.sessionId })
    );
    const session = (await read.json()).session;
    expect(session.state).toBe('awaiting_answer');
    // Nothing of the life game is in what an older build is sent.
    expect(JSON.stringify(session)).not.toMatch(/"(life|age|stage|bars|lifeDate)"/);

    const world = await worldRoute.GET(
      request('GET', '/api/v1/world', { ...old, token: guest.token }),
      ctx({})
    );
    expect(world.status).toBe(200);
    expect(JSON.stringify(await world.json())).not.toMatch(/"(life|lifeSheet|bars)"/);

    // The story is a story: no sheet, no life clock, no bars, no deal.
    const [storyline] = await db
      .select()
      .from(t.storylines)
      .where(eq(t.storylines.id, story.storylineId));
    expect(storyline.lifeSheet).toBeNull();
    const [row] = await db
      .select()
      .from(t.storylineSessions)
      .where(eq(t.storylineSessions.id, story.sessionId));
    expect(row).toMatchObject({ age: null, stage: null, lifeDate: null });
    expect(await barsOf(guest.id)).toBeUndefined();
    expect(await dealsOf(guest.id)).toHaveLength(0);
    expect(getFakeGenerator().calls.map((c) => c.promptName)).not.toContain('life.deal');
  });
});

describe('what analytics is sent', () => {
  it('is the tier and counts: never a name, a town or a word of the sheet', async () => {
    const first = (await (await deal()).json()).deal;
    const second = (await (await reroll(first)).json()).deal;
    await start(second);

    expect(captured.map((c) => c.event.name)).toEqual([
      'life_dealt',
      'life_rerolled',
      'life_started',
    ]);
    const allowed = new Set<string>(ALLOWED_PROPERTY_KEYS);
    for (const { userId, event } of captured) {
      expect(userId).toBe(accountA);
      const properties = event.properties as Record<string, unknown>;
      expect(Object.keys(properties).sort()).toEqual(['guest', 'rarity', 'rerolls_used']);
      for (const key of Object.keys(properties)) expect(allowed.has(key)).toBe(true);
      const sent = JSON.stringify(event);
      for (const word of [...wordsOf(first.sheet), ...wordsOf(second.sheet)]) {
        expect(sent).not.toContain(word);
      }
    }
  });
});
