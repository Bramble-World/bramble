import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

/**
 * The player's own pronouns: `PUT /api/v1/me/pronouns`, `GET /api/me`'s
 * `pronouns`, the self person they live on, and what a guest's claim does with
 * them. Against a real database; `requireCurrentUser` resolves a seeded row,
 * and the analytics sink is a list (the consent check is the real one).
 */
const captured: Array<{ userId: string; event: { name: string; properties: unknown } }> = [];

vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  const reader = () => import('@/lib/services/users/users.reader');
  return {
    ...actual,
    track: async (userId: string, event: never) => {
      if (!(await (await reader()).sendsUsageEvents(userId))) return;
      captured.push({ userId, event });
    },
    trackAlias: async () => {},
  };
});

const { db } = await import('@/index');
const { users, persons } = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const { createGuest } = await import('@/lib/services/guests/guests.service');
const { claimGuest } = await import('@/lib/services/guests/guests.claim');
const { ensureSelfPerson } = await import('@/lib/services/persons/self');
const pronounsRoute = await import('@/app/api/v1/me/pronouns/route');
const meRoute = await import('@/app/api/me/route');

const CLERK_ACCOUNT = 'user_pronouns_account';
const CLERK_CLAIM = 'user_pronouns_claim';
const CLERKS = [CLERK_ACCOUNT, CLERK_CLAIM];
const guestIds: string[] = [];

const put = (body: unknown) =>
  new Request('http://api.test/api/v1/me/pronouns', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const getMe = () => new Request('http://api.test/api/me');

function actAs(userId: string) {
  auth.requireCurrentUser.mockImplementation(async () => {
    const user = await userReader.getUserById(userId);
    if (!user) throw new Error(`test fixture: no user ${userId}`);
    return user;
  });
}

async function makeAccount(clerkId: string, self?: { pronouns: 'he' | 'she' | 'they' | null }) {
  const [row] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@pronouns.local` })
    .returning({ id: users.id });
  if (self) {
    await db
      .insert(persons)
      .values({ userId: row.id, name: 'Blossom', isSelf: true, pronouns: self.pronouns });
  }
  return row.id;
}

async function makeGuest() {
  const guest = await createGuest(null);
  guestIds.push(guest.user.id);
  return guest.user.id;
}

const selvesOf = (userId: string) =>
  db
    .select({ id: persons.id, pronouns: persons.pronouns })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));

async function cleanUp() {
  await db.delete(users).where(inArray(users.clerkId, CLERKS));
  if (guestIds.length) await db.delete(users).where(inArray(users.id, guestIds));
}

beforeEach(async () => {
  vi.clearAllMocks();
  captured.length = 0;
  await cleanUp();
});

afterAll(cleanUp);

describe('PUT /api/v1/me/pronouns', () => {
  it("sets a guest's, on the self person made with them", async () => {
    const guestId = await makeGuest();
    actAs(guestId);

    const res = await pronounsRoute.PUT(put({ pronouns: 'he', source: 'onboarding' }), undefined);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ pronouns: 'he' });
    expect(await selvesOf(guestId)).toEqual([{ id: expect.any(String), pronouns: 'he' }]);
    expect(captured).toEqual([
      {
        userId: guestId,
        event: { name: 'you_pronouns_set', properties: { source: 'onboarding' } },
      },
    ]);
  });

  it('makes a self person for an account that has none', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT);
    actAs(accountId);
    expect(await selvesOf(accountId)).toEqual([]);

    const res = await pronounsRoute.PUT(put({ pronouns: 'she' }), undefined);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ pronouns: 'she' });
    expect(await selvesOf(accountId)).toEqual([{ id: expect.any(String), pronouns: 'she' }]);
    // No source sent: settings.
    expect(captured.map((c) => c.event)).toEqual([
      { name: 'you_pronouns_set', properties: { source: 'settings' } },
    ]);
  });

  it('updates an existing self person, and only that', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT, { pronouns: 'they' });
    const [before] = await selvesOf(accountId);
    await db.insert(persons).values({ userId: accountId, name: 'Maya', pronouns: 'she' });
    actAs(accountId);

    const res = await pronounsRoute.PUT(put({ pronouns: 'he', source: 'ask' }), undefined);
    expect(res.status).toBe(200);
    expect(await selvesOf(accountId)).toEqual([{ id: before.id, pronouns: 'he' }]);
    const [maya] = await db
      .select({ pronouns: persons.pronouns })
      .from(persons)
      .where(and(eq(persons.userId, accountId), eq(persons.name, 'Maya')));
    expect(maya.pronouns).toBe('she');
  });

  it('refuses anything else with a 400 naming the field, and changes nothing', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT, { pronouns: 'she' });
    actAs(accountId);

    for (const body of [{ pronouns: 'it' }, { pronouns: null }, {}, { pronouns: 'HE' }]) {
      const res = await pronounsRoute.PUT(put(body), undefined);
      expect(res.status).toBe(400);
      const error = await res.json();
      expect(error.error.code).toBe('VALIDATION_ERROR');
      expect(error.error.fields).toHaveProperty('pronouns');
    }
    expect((await selvesOf(accountId))[0].pronouns).toBe('she');
    expect(captured).toEqual([]);
  });

  it('saves them whatever the source says, reading an unknown or null one as settings', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT);
    actAs(accountId);

    for (const source of ['widget', null, 7]) {
      const res = await pronounsRoute.PUT(put({ pronouns: 'they', source }), undefined);
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ pronouns: 'they' });
    }
    expect((await selvesOf(accountId))[0].pronouns).toBe('they');
    expect(captured.map((c) => c.event.properties)).toEqual([
      { source: 'settings' },
      { source: 'settings' },
      { source: 'settings' },
    ]);
  });

  it('sends no event when usage data is off', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT);
    await db.update(users).set({ shareUsage: false }).where(eq(users.id, accountId));
    actAs(accountId);

    expect((await pronounsRoute.PUT(put({ pronouns: 'they' }), undefined)).status).toBe(200);
    expect(captured).toEqual([]);
  });
});

describe('GET /api/me pronouns', () => {
  it('is null with no self person, null when unset, and the value once set', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT);
    actAs(accountId);
    expect((await (await meRoute.GET(getMe())).json()).pronouns).toBeNull();

    await db.transaction((tx) => ensureSelfPerson(tx, accountId));
    expect((await (await meRoute.GET(getMe())).json()).pronouns).toBeNull();

    await pronounsRoute.PUT(put({ pronouns: 'he' }), undefined);
    expect((await (await meRoute.GET(getMe())).json()).pronouns).toBe('he');
  });

  it("answers a guest's", async () => {
    const guestId = await makeGuest();
    actAs(guestId);
    expect((await (await meRoute.GET(getMe())).json()).pronouns).toBeNull();
    await pronounsRoute.PUT(put({ pronouns: 'she' }), undefined);
    expect((await (await meRoute.GET(getMe())).json()).pronouns).toBe('she');
  });
});

describe('a guest claimed into an account', () => {
  const claimInto = (guestId: string) =>
    claimGuest({
      guestId,
      clerkId: CLERK_CLAIM,
      fetchIdentity: async () => ({ email: `${CLERK_CLAIM}@pronouns.local`, verified: true }),
    });

  async function guestWith(pronouns: 'he' | 'she' | 'they' | null) {
    const guestId = await makeGuest();
    if (pronouns) await db.update(persons).set({ pronouns }).where(eq(persons.userId, guestId));
    return guestId;
  }

  it("keeps the account's own when it has them", async () => {
    const accountId = await makeAccount(CLERK_CLAIM, { pronouns: 'she' });
    const guestId = await guestWith('he');

    expect(await claimInto(guestId)).toEqual({ merged: true, userId: accountId });
    expect((await selvesOf(accountId)).map((s) => s.pronouns)).toEqual(['she']);
  });

  it("takes the guest's when the account has none", async () => {
    const accountId = await makeAccount(CLERK_CLAIM, { pronouns: null });
    const [accountSelf] = await selvesOf(accountId);
    const guestId = await guestWith('he');

    expect(await claimInto(guestId)).toEqual({ merged: true, userId: accountId });
    expect(await selvesOf(accountId)).toEqual([{ id: accountSelf.id, pronouns: 'he' }]);
  });

  it("keeps the account's unset when the guest never said either", async () => {
    const accountId = await makeAccount(CLERK_CLAIM, { pronouns: null });
    const guestId = await guestWith(null);

    await claimInto(guestId);
    expect((await selvesOf(accountId)).map((s) => s.pronouns)).toEqual([null]);
  });

  it("takes the guest's self, pronouns and all, into an account with no self", async () => {
    const accountId = await makeAccount(CLERK_CLAIM);
    const guestId = await guestWith('they');

    await claimInto(guestId);
    expect((await selvesOf(accountId)).map((s) => s.pronouns)).toEqual(['they']);
  });
});

describe('ensureSelfPerson', () => {
  it('called twice at once gives one self person, the same to both', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT);

    const [a, b] = await Promise.all([
      db.transaction((tx) => ensureSelfPerson(tx, accountId)),
      db.transaction((tx) => ensureSelfPerson(tx, accountId)),
    ]);
    expect(a.id).toBe(b.id);
    expect(await selvesOf(accountId)).toHaveLength(1);
  });

  it('returns the self person that is already there', async () => {
    const accountId = await makeAccount(CLERK_ACCOUNT, { pronouns: 'he' });
    const [self] = await selvesOf(accountId);
    expect(await db.transaction((tx) => ensureSelfPerson(tx, accountId))).toEqual({ id: self.id });
  });
});
