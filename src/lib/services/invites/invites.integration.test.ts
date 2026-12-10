import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';

/**
 * Invites and stories for two, end to end against a real database and the
 * fake model: the routes, accepting once, both sides made and cast, the side
 * coming next on each desk, and the rename when a player leaves.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake', PUSH_ENABLED: 'true' } };
});
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
vi.mock('../push/apns', () => ({
  apnsConfigured: () => true,
  sendPush: vi.fn(async () => ({ kind: 'delivered' })),
}));
const captured: Array<{ userId: string; event: { name: string; properties: unknown } }> = [];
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
const {
  characters,
  duets,
  events,
  invites,
  persons,
  plans,
  pushDevices,
  storylines,
  storylineSessions,
  storyTemplates,
  storyTurns,
  users,
} = await import('@/db/schema/tables');
const apns = vi.mocked(await import('../push/apns'));
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { advanceSession, commitChoice } = await import('../generation/turns.service');
const sessions = await import('../sessions/sessions.service');
const { instantiateTemplate, nextStoryFor, startNextStory } = await import('../pool/next.service');
const { acceptInvite, createInvite, MAX_INVITES_PER_DAY, MAX_OPEN_INVITES, readInvite } =
  await import('./invites.service');
const { purgeUsersByEmail } = await import('../users/users.writer');
const { InviteExpiredError, InviteUsedError, OwnInviteError, RateLimitError } =
  await import('@/lib/utils/errors');
const createRoute = await import('@/app/api/v1/invites/route');
const readRoute = await import('@/app/api/v1/invites/[code]/route');
const acceptRoute = await import('@/app/api/v1/invites/[code]/accept/route');

const CLERK = 'user_invites_';
const SEED_SLUG = 'invites-test-seed';
const fake = createFakeGenerator();
registerFixtures(fake);
let seedId: string;

async function newUser(name: string) {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@invites.local` })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'You', isSelf: true });
  return user.id;
}

const as = (id: string, isGuest = false) =>
  auth.requireCurrentUser.mockResolvedValue({ id, isGuest } as never);
const post = (url: string, body: unknown) =>
  new Request(`http://api.test${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const ctx = (code: string) => ({ params: Promise.resolve({ code }) });

/** Plays a seed story to its ending, so the next story is offered. */
async function finishAStory(userId: string) {
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, seedId, SEED_STORIES['close-friends'])
  );
  const session = await sessions.getSession(userId, sessionId);
  await db.update(storylines).set({ targetBeats: 6 }).where(eq(storylines.id, session.storylineId));
  const first = await advanceSession(userId, sessionId, { generator: fake });
  await commitChoice(userId, first.id, first.choices[0].id);
  const ending = await advanceSession(userId, sessionId, { generator: fake });
  expect(ending.isEnding).toBe(true);
  return sessionId;
}

beforeAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(eq(storyTemplates.slug, SEED_SLUG));
  [{ id: seedId }] = await db
    .insert(storyTemplates)
    .values({
      origin: 'seed',
      slug: SEED_SLUG,
      status: 'ready',
      content: SEED_STORIES['close-friends'],
    })
    .returning({ id: storyTemplates.id });
});

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  auth.requireCurrentUser.mockReset();
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(eq(storyTemplates.slug, SEED_SLUG));
});

describe('the invite routes', () => {
  it('makes an invite for an account, refuses a guest, and shows it to anyone', async () => {
    const maya = await newUser('maya');
    as(maya);
    const made = await createRoute.POST(
      post('/api/v1/invites', { firstName: ' Maya ' }),
      undefined as never
    );
    expect(made.status).toBe(201);
    const { invite } = await made.json();
    expect(invite.code).toMatch(/^[A-Z]{6}$/);
    expect(invite.url).toBe(`https://www.brambleworld.com/invite/${invite.code}`);

    // A guest, as the app's auth reports one: the route only reads `isGuest`.
    as(await newUser('guest'), true);
    const refused = await createRoute.POST(
      post('/api/v1/invites', { firstName: 'Sam' }),
      undefined as never
    );
    expect(refused.status).toBe(403);

    const read = await readRoute.GET(
      new Request('http://api.test/x'),
      ctx(invite.code.toLowerCase())
    );
    expect(read.status).toBe(200);
    expect((await read.json()).invite).toMatchObject({ inviterFirstName: 'Maya', state: 'open' });

    const acceptAsGuest = await acceptRoute.POST(
      post(`/api/v1/invites/${invite.code}/accept`, { firstName: 'Sam' }),
      ctx(invite.code)
    );
    expect(acceptAsGuest.status).toBe(403);
  });

  it('refuses a first name that is not one: 400', async () => {
    as(await newUser('maya'));
    const response = await createRoute.POST(
      post('/api/v1/invites', { firstName: '@@' }),
      undefined as never
    );
    expect(response.status).toBe(400);
  });

  it('answers an unknown code with 404', async () => {
    as(await newUser('maya'));
    const response = await readRoute.GET(new Request('http://api.test/x'), ctx('ZZZZZZ'));
    expect(response.status).toBe(404);
  });
});

describe('accepting', () => {
  it('makes a story for two: a side each, the other cast by the name they gave', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const { code } = await createInvite(maya, 'Maya');

    const { duetId } = await acceptInvite(sam, code, 'Sam');

    const [duet] = await db.select().from(duets).where(eq(duets.id, duetId));
    expect(duet).toMatchObject({
      sideAUserId: maya,
      sideBUserId: sam,
      sideAName: 'Maya',
      sideBName: 'Sam',
    });
    const sides = await db.select().from(storyTemplates).where(eq(storyTemplates.duetId, duetId));
    expect(sides.map((s) => [s.userId, s.origin, s.status]).sort()).toEqual(
      [
        [maya, 'duet', 'ready'],
        [sam, 'duet', 'ready'],
      ].sort()
    );
    const mayaSide = sides.find((s) => s.userId === maya)!;
    const samSide = sides.find((s) => s.userId === sam)!;
    expect(mayaSide.content!.cast[duet.sideAPartnerIndex].name).toBe('Sam');
    expect(samSide.content!.cast[duet.sideBPartnerIndex].name).toBe('Maya');
    expect(JSON.stringify(mayaSide.content)).not.toContain('{partner}');

    expect(await readInvite(code)).toMatchObject({ state: 'accepted' });
  });

  /** A time zone where it's now inside, or outside, the 00:00–08:00 floor. */
  function zoneWhere(asleep: boolean): string {
    const zones = Array.from(
      { length: 24 },
      (_, i) => `Etc/GMT${i - 11 >= 0 ? '-' : '+'}${Math.abs(i - 11)}`
    );
    const hourIn = (zone: string) =>
      Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: zone,
          hour: 'numeric',
          hourCycle: 'h23',
        }).format(new Date())
      );
    // Away from the floor's edges, so the test can't straddle one.
    return zones.find((zone) =>
      asleep ? hourIn(zone) >= 2 && hourIn(zone) <= 5 : hourIn(zone) >= 11 && hourIn(zone) <= 20
    )!;
  }

  it('tells the inviter their friend said yes, once, without a name', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    await db.update(users).set({ pushEnabled: true }).where(eq(users.id, maya));
    await db.insert(pushDevices).values({
      userId: maya,
      token: 'cd'.repeat(32),
      environment: 'production',
      timeZone: zoneWhere(false),
      lastSeenAt: new Date(),
    });
    const { code } = await createInvite(maya, 'Maya');
    apns.sendPush.mockClear();
    captured.length = 0;

    await acceptInvite(sam, code, 'Sam');
    await acceptInvite(sam, code, 'Sam');

    expect(apns.sendPush).toHaveBeenCalledTimes(1);
    const [, message, kind] = apns.sendPush.mock.calls[0];
    expect(kind).toBe('invite_accepted');
    expect(message).toEqual({
      title: 'your friend said yes.',
      body: 'your story for two is next.',
    });
    expect(JSON.stringify(message)).not.toMatch(/sam|maya/i);
    const names = (who: string) =>
      captured.filter((c) => c.userId === who).map((c) => c.event.name);
    expect(names(sam)).toEqual(['invite_accepted']);
    expect(names(maya)).toEqual(['invite_was_accepted', 'push_sent']);
  });

  it('never tells an inviter between 00:00 and 08:00 where they are', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    await db.update(users).set({ pushEnabled: true }).where(eq(users.id, maya));
    await db.insert(pushDevices).values({
      userId: maya,
      token: 'c1'.repeat(32),
      environment: 'production',
      timeZone: zoneWhere(true),
      lastSeenAt: new Date(),
    });
    const { code } = await createInvite(maya, 'Maya');
    apns.sendPush.mockClear();
    captured.length = 0;

    await acceptInvite(sam, code, 'Sam');

    expect(apns.sendPush).not.toHaveBeenCalled();
    expect(captured.filter((c) => c.userId === maya).map((c) => c.event.name)).toEqual([
      'invite_was_accepted',
    ]);
  });

  it("doesn't notify an inviter with notifications off, but still records it", async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    await db.update(users).set({ pushEnabled: false }).where(eq(users.id, maya));
    await db.insert(pushDevices).values({
      userId: maya,
      token: 'ef'.repeat(32),
      environment: 'production',
      timeZone: 'America/New_York',
      lastSeenAt: new Date(),
    });
    const { code } = await createInvite(maya, 'Maya');
    apns.sendPush.mockClear();
    captured.length = 0;

    await acceptInvite(sam, code, 'Sam');

    expect(apns.sendPush).not.toHaveBeenCalled();
    expect(captured.filter((c) => c.userId === maya).map((c) => c.event.name)).toEqual([
      'invite_was_accepted',
    ]);
  });

  it('is once only: the same player gets the same story, anyone else is told it is used', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const ana = await newUser('ana');
    const { code } = await createInvite(maya, 'Maya');
    const first = await acceptInvite(sam, code, 'Sam');
    expect(await acceptInvite(sam, code, 'Sam')).toEqual(first);
    await expect(acceptInvite(ana, code, 'Ana')).rejects.toBeInstanceOf(InviteUsedError);
    expect(await db.select().from(duets).where(eq(duets.sideAUserId, maya))).toHaveLength(1);
  });

  it('refuses your own invite, and one past its 7 days', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const { code } = await createInvite(maya, 'Maya');
    await expect(acceptInvite(maya, code, 'Maya')).rejects.toBeInstanceOf(OwnInviteError);

    const old = await createInvite(maya, 'Maya', new Date(Date.now() - 8 * 24 * 60 * 60 * 1000));
    expect(await readInvite(old.code)).toMatchObject({ state: 'expired' });
    await expect(acceptInvite(sam, old.code, 'Sam')).rejects.toBeInstanceOf(InviteExpiredError);
  });

  it('never gives a pair the same premise twice while there are others', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const premises = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const { code } = await createInvite(maya, 'Maya');
      const { duetId } = await acceptInvite(sam, code, 'Sam');
      const [duet] = await db
        .select({ premise: duets.premise })
        .from(duets)
        .where(eq(duets.id, duetId));
      premises.add(duet.premise);
    }
    expect(premises.size).toBe(3);
  });
});

describe('limits', () => {
  it(`keeps ${MAX_OPEN_INVITES} open at once`, async () => {
    const maya = await newUser('maya');
    for (let i = 0; i < MAX_OPEN_INVITES; i += 1) await createInvite(maya, 'Maya');
    await expect(createInvite(maya, 'Maya')).rejects.toBeInstanceOf(RateLimitError);
  });

  it(`makes ${MAX_INVITES_PER_DAY} a day, open or not`, async () => {
    const maya = await newUser('maya');
    const now = new Date();
    await db.insert(invites).values(
      Array.from({ length: MAX_INVITES_PER_DAY }, (_, i) => ({
        code: `TEST${String.fromCharCode(65 + i)}${String.fromCharCode(65 + i)}`,
        inviterUserId: maya,
        inviterName: 'Maya',
        expiresAt: new Date(now.getTime() + 1000),
        acceptedAt: now,
        createdAt: now,
      }))
    );
    await expect(createInvite(maya, 'Maya')).rejects.toBeInstanceOf(RateLimitError);
  });
});

describe('on the desk', () => {
  it("is each player's next story, names the other, and links its side once started", async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const { code } = await createInvite(maya, 'Maya');
    const { duetId } = await acceptInvite(sam, code, 'Sam');

    for (const [player, partner] of [
      [maya, 'Sam'],
      [sam, 'Maya'],
    ] as const) {
      const ended = await finishAStory(player);
      const next = await nextStoryFor(player, ended);
      expect(next).toMatchObject({
        origin: 'duet',
        withPartner: partner,
        fromPool: false,
        fromChatGPT: false,
      });

      const { sessionId } = await startNextStory(player, ended, { how: 'begin_now' });
      const session = await sessions.getSession(player, sessionId);
      const [line] = await db
        .select()
        .from(storylines)
        .where(eq(storylines.id, session.storylineId));
      expect(line.duetId).toBe(duetId);
    }

    const [duet] = await db.select().from(duets).where(eq(duets.id, duetId));
    expect(duet.sideAStorylineId).not.toBeNull();
    expect(duet.sideBStorylineId).not.toBeNull();
    const [samInMayas] = await db
      .select({ name: persons.name })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(eq(characters.id, duet.sideAPartnerCharacterId!));
    expect(samInMayas.name).toBe('Sam');
  });

  it('tells the other player, in their own record, that their partner started', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const { code } = await createInvite(maya, 'Maya');
    await acceptInvite(sam, code, 'Sam');
    const ended = await finishAStory(sam);
    captured.length = 0;

    await startNextStory(sam, ended, { how: 'begin_now' });

    expect(captured.filter((c) => c.event.name.startsWith('duet_'))).toEqual([
      { userId: sam, event: { name: 'duet_started', properties: { side: 'b' } } },
      { userId: maya, event: { name: 'duet_partner_started', properties: { side: 'b' } } },
    ]);
  });

  it('is never offered to anyone else', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const ana = await newUser('ana');
    const { code } = await createInvite(maya, 'Maya');
    await acceptInvite(sam, code, 'Sam');
    const ended = await finishAStory(ana);
    const next = await nextStoryFor(ana, ended);
    expect(next?.origin).not.toBe('duet');
  });
});

describe('when a player leaves', () => {
  it('renames them on the other side, and leaves nothing of their name there', async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const { code } = await createInvite(maya, 'Maya');
    const { duetId } = await acceptInvite(sam, code, 'Sam');
    const ended = await finishAStory(maya);
    await startNextStory(maya, ended, { how: 'begin_now' });
    // A plan on Maya's calendar (soon) that names Sam.
    const [mine] = await db.select().from(duets).where(eq(duets.id, duetId));
    const [session] = await db
      .select({ id: storylineSessions.id })
      .from(storylineSessions)
      .where(eq(storylineSessions.storylineId, mine.sideAStorylineId!));
    const [beat] = await db
      .insert(storyTurns)
      .values({ sessionId: session.id, turnOrder: 99, narrativeContent: 'x', isEnding: true })
      .returning({ id: storyTurns.id });
    await db.insert(plans).values({
      userId: maya,
      storylineId: mine.sideAStorylineId!,
      sessionId: session.id,
      turnId: beat.id,
      source: 'invite',
      status: 'accepted',
      title: "movie night at Sam's",
      place: "Sam's place",
      note: 'Sam says bring snacks',
      localDate: '2026-12-12',
      timeZone: 'UTC',
    });

    // How the cast texts can name them too: every person in Maya's side.
    const cast = await db
      .select({ personId: characters.personId })
      .from(characters)
      .where(eq(characters.storylineId, mine.sideAStorylineId!));
    const texting = {
      case: 'all lowercase',
      punctuation: 'none',
      shape: 'one text at a time',
      length: 'a few words',
      abbreviations: 'some',
      emoji: [],
      emojiHowOften: 'never',
      words: [],
      slang: [],
      feelings: 'jokes it off',
      samples: ['is Sam coming or', 'lol ok'],
    } as const;
    for (const { personId } of cast) {
      await db
        .update(persons)
        .set({
          voiceProfile: {
            texting: { ...texting, emoji: [], words: [], slang: [], samples: [...texting.samples] },
          },
        })
        .where(eq(persons.id, personId));
    }

    await purgeUsersByEmail('sam@invites.local');

    const [duet] = await db.select().from(duets).where(eq(duets.id, duetId));
    expect(duet.sideBUserId).toBeNull();
    expect(duet.sideBName).not.toBe('Sam');
    const [renamed] = await db
      .select({ name: persons.name })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(eq(characters.id, duet.sideAPartnerCharacterId!));
    expect(renamed.name).toBe(duet.sideBName);

    const text = JSON.stringify(
      await db.select().from(events).where(eq(events.storylineId, duet.sideAStorylineId!))
    );
    expect(text).not.toMatch(/\bSam\b/);
    const voices = await db
      .select({ voiceProfile: persons.voiceProfile })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(eq(characters.storylineId, duet.sideAStorylineId!));
    expect(voices.length).toBeGreaterThan(0);
    expect(JSON.stringify(voices)).not.toMatch(/\bSam\b/);
    expect(JSON.stringify(voices)).toContain(`is ${duet.sideBName} coming or`);
    const [plan] = await db.select().from(plans).where(eq(plans.userId, maya));
    expect(JSON.stringify(plan)).not.toMatch(/\bSam\b/);
    expect(plan.title).toBe(`movie night at ${duet.sideBName}'s`);
    expect(
      await db
        .select()
        .from(storyTemplates)
        .where(and(eq(storyTemplates.duetId, duetId), inArray(storyTemplates.userId, [sam])))
    ).toHaveLength(0);
  });

  it("renames them in the other side's template when that side hasn't started", async () => {
    const maya = await newUser('maya');
    const sam = await newUser('sam');
    const { code } = await createInvite(maya, 'Maya');
    const { duetId } = await acceptInvite(sam, code, 'Sam');

    await purgeUsersByEmail('sam@invites.local');

    const [side] = await db.select().from(storyTemplates).where(eq(storyTemplates.duetId, duetId));
    expect(side.userId).toBe(maya);
    expect(JSON.stringify(side.content)).not.toMatch(/\bSam\b/);
  });
});
