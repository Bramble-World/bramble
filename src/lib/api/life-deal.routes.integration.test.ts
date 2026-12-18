import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';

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
const { lifeInProgress } = await import('@/lib/services/life/deal.service');
const { localDate } = await import('@/lib/utils/local-time');
const { tabBalanceCents } = await import('@/lib/services/phone/tab.service');
const { STARTING_BALANCE_CENTS } = await import('@/lib/phone/tab/ledger');
const { startingBalanceCents } = await import('@/lib/life/deal/balance');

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
const reroll = (options?: Options) =>
  rerollRoute.POST(request('POST', '/api/v1/life/deal/reroll', options), ctx({}));
const start = (dealId: string, options?: Options) =>
  startRoute.POST(
    request('POST', '/api/v1/life/deal/start', { ...options, body: { dealId } }),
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
  vi.clearAllMocks();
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
    expect(sheet.twist).toEqual({ label: expect.any(String), text: expect.any(String) });

    // Stored as a valid sheet, with the draw's seed, on the one open deal.
    const [row] = await dealsOf(accountA);
    expect(row.id).toBe(body.deal.id);
    expect(lifeSheetSchema.safeParse(row.sheet).success).toBe(true);
    expect(row).toMatchObject({ rerollsUsed: 0, startedAt: null, storylineId: null });
    expect(row.seen).toContain(sheet.name);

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

  it('keeps nothing when the writing does not cover the draw', async () => {
    getFakeGenerator().register(lifeDealPrompt, ({ vars }) => {
      const writing = fakeLifeWriting(vars.draw);
      return { ...writing, cast: writing.cast.slice(1) };
    });
    const res = await deal();
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe('GENERATION_UNUSABLE');
    // Dealt again once from a new seed, then given up on.
    expect(getFakeGenerator().calls).toHaveLength(2);
    expect(await dealsOf(accountA)).toHaveLength(0);
    expect(captured).toHaveLength(0);
  });
});

describe('POST /api/v1/life/deal/reroll', () => {
  it('deals again twice, never repeating what was shown, then refuses', async () => {
    const first = (await (await deal()).json()).deal;
    const [stored] = await dealsOf(accountA);
    const shown = new Set(stored.seen);

    const second = await reroll();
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

    const three = (await (await reroll()).json()).deal;
    expect(three.rerollsLeft).toBe(0);
    expect(new Set([first.sheet.name, two.sheet.name, three.sheet.name]).size).toBe(3);

    const refused = await reroll();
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

  it('uses one re-roll when it is tapped twice at once', async () => {
    await deal();
    const [a, b] = await Promise.all([reroll(), reroll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const [row] = await dealsOf(accountA);
    expect(row.rerollsUsed).toBe(1);
    expect((await a.json()).deal.rerollsLeft).toBe(1);
    expect((await b.json()).deal.rerollsLeft).toBe(1);
    expect(only('life_rerolled')).toHaveLength(1);
  });

  it('is a 404 with no deal to re-roll', async () => {
    const res = await reroll();
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
    expect(getFakeGenerator().calls).toHaveLength(0);
  });
});

describe('POST /api/v1/life/deal/start', () => {
  it('starts the life: storyline, session, cast, clock and bars, and returns the session', async () => {
    const dealt = (await (await deal()).json()).deal;
    const res = await start(dealt.id, { headers: { 'x-bramble-timezone': 'America/Chicago' } });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['life', 'session']);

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
    const first = await (await start(dealt.id)).json();
    const again = await start(dealt.id);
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
    await start(dealt.id);
    getFakeGenerator().calls.length = 0;

    const another = await deal();
    expect(another.status).toBe(409);
    expect((await another.json()).error.code).toBe('LIFE_IN_PROGRESS');
    expect((await reroll()).status).toBe(404);
    // A second open deal, however it came to be, cannot be started over a life.
    const [stray] = await db
      .insert(t.lifeDeals)
      .values({ userId: accountA, sheet: (await dealsOf(accountA))[0].sheet, seed: 1 })
      .returning({ id: t.lifeDeals.id });
    const refused = await start(stray.id);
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
    const notTheirs = await start(dealt.id);
    expect(notTheirs.status).toBe(404);
    expect((await start('7b0c3c0a-5d55-4f52-9b62-2f8f2b0f6f3e')).status).toBe(404);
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
    await start(dealt.id);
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
    const body = await (await start(dealt.id)).json();
    expect(body.life.date).toBe(localDate(new Date(), 'UTC'));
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
    const { life } = await (await start(dealt.id)).json();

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
  it('refuses a beat: nothing is written, spent or asked of a model', async () => {
    const dealt = (await (await deal()).json()).deal;
    const { session } = await (await start(dealt.id)).json();
    getFakeGenerator().calls.length = 0;

    const res = await turn(session.id);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('LIFE_NOT_PLAYABLE');
    await Promise.allSettled(afterWork.splice(0));
    expect(getFakeGenerator().calls).toHaveLength(0);
    expect(
      await db.select().from(t.storyTurns).where(eq(t.storyTurns.sessionId, session.id))
    ).toHaveLength(0);

    // The session still reads as it did.
    const read = await sessionRoute.GET(
      request('GET', `/api/v1/sessions/${session.id}`),
      ctx({ sessionId: session.id })
    );
    expect(read.status).toBe(200);
    expect((await read.json()).session).toMatchObject({ state: 'awaiting_turn', turn: null });
  });
});

describe('a guest', () => {
  it('is dealt a life, re-rolls it and starts it, before signing up', async () => {
    const guest = await newGuest();
    const dealt = await deal({ token: guest.token });
    expect(dealt.status).toBe(201);
    const rerolled = await reroll({ token: guest.token });
    expect(rerolled.status).toBe(200);
    const { deal: onOffer } = await rerolled.json();
    expect(onOffer.rerollsLeft).toBe(1);

    const started = await start(onOffer.id, { token: guest.token });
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
    const started = await start(dealt.id);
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
    const life = (await (await start(dealt.id, { token: guest.token })).json()).life;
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

  it("keeps the account's own life when it is already living one", async () => {
    const own = (await (await deal()).json()).deal;
    const ownLife = (await (await start(own.id)).json()).life;
    const ownBars = await barsOf(accountA);

    const guest = await newGuest();
    const dealt = (await (await deal({ token: guest.token })).json()).deal;
    const guestLife = (await (await start(dealt.id, { token: guest.token })).json()).life;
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
        await reroll(options),
        await start('7b0c3c0a-5d55-4f52-9b62-2f8f2b0f6f3e', options),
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
    const second = (await (await reroll()).json()).deal;
    await start(second.id);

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
