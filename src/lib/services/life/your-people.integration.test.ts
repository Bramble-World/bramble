import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, like, sql } from 'drizzle-orm';

/**
 * "who's in your life?" (life state, unit 5) through the real route against a
 * real database: who is in which section, who is never shown, "last seen in",
 * the switches, the unmet-names filter across stories, two players kept
 * apart, guests, and a deleted ChatGPT story.
 */
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));

/** A failure injected into the one read every request makes. */
const broken = vi.hoisted(() => ({ read: false }));
vi.mock('@/lib/life/shown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/life/shown')>();
  return {
    ...actual,
    unmetNames: (...args: Parameters<typeof actual.unmetNames>) => {
      if (broken.read) throw Object.assign(new Error('boom: Maya said something'), { code: 'XX' });
      return actual.unmetNames(...args);
    },
  };
});

const { env } = await import('@/env');
const { db } = await import('@/index');
const {
  personStandingChanges,
  personStandings,
  persons: personsTable,
  storylines: storylinesTable,
  storylineSessions,
  storyTemplates,
  users,
} = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const timeline = await import('@/lib/services/timeline/timeline.service');
const { deleteStory } = await import('@/lib/services/chatgpt/chatgpt.service');
const { baselineFor } = await import('@/lib/life/standing');
const { cellsFor } = await import('@/lib/life/on-screen');
const { lifeScreenCovers } = await import('./your-people.service');
const route = await import('@/app/api/v1/people/route');

const CLERK = 'user_yourpeople_';
type CastTier = 'main' | 'supporting' | 'extra';

const original = { LIFE_SCREEN: env.LIFE_SCREEN, LIFE_STATE: env.LIFE_STATE };
const mutableEnv = env as { LIFE_SCREEN: string; LIFE_STATE: string };

async function makeUser(
  name: string,
  role: 'admin' | 'player' = 'admin',
  isGuest = false
): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({
      clerkId: `${CLERK}${name}`,
      email: `${name}@yourpeople.local`,
      role,
      isGuest,
      guestExpiresAt: isGuest ? new Date(Date.now() + 86_400_000) : null,
    })
    .returning({ id: users.id });
  await persons.getOrCreateSelfPerson(user.id, 'Blossom');
  return user.id;
}

async function call(clerkSuffix: string) {
  auth.requireCurrentUser.mockImplementation(async () => {
    const user = await userReader.getUserByClerkId(`${CLERK}${clerkSuffix}`);
    if (!user) throw new Error(`test fixture: no user for ${clerkSuffix}`);
    return user;
  });
  const response = await route.GET(new Request('http://api.test/api/v1/people'), {} as never);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    life: null | {
      yourPeople: Shown[];
      aroundYou: Shown[];
    };
  };
}

type Shown = {
  person: { id: string; name: string; isSelf: boolean };
  relationshipType: string | null;
  lastSeenIn: string;
  standing: { cells: number; line: string | null; remembers: string | null; moved: string | null };
};

const names = (people: Shown[] | undefined) => (people ?? []).map((p) => p.person.name);

/**
 * A ready story and a playthrough of it, last played `minutesAgo`. `met`
 * people are in its opening beat (where the playhead is); `later` people only
 * in a beat the playhead hasn't reached. A name in `reuse` is that person.
 */
async function story(
  userId: string,
  title: string,
  cast: { met?: string[]; later?: string[]; reuse?: Record<string, string> },
  minutesAgo = 0
): Promise<{ storylineId: string; sessionId: string; people: Record<string, string> }> {
  const storyline = await storylines.createStoryline(userId, {
    title,
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const me = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const people: Record<string, string> = {};
  const characterOf = async (name: string) => {
    const personId = cast.reuse?.[name] ?? (await persons.createPerson(userId, { name })).id;
    people[name] = personId;
    return (await storylines.castCharacter(userId, storyline.id, personId)).id;
  };
  const met = await Promise.all((cast.met ?? []).map(characterOf));
  const later = await Promise.all((cast.later ?? []).map(characterOf));
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'Everyone was at the party.',
    participantCharacterIds: [me.id, ...met],
  });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Much later',
    description: 'Someone new turns up.',
    participantCharacterIds: [me.id, ...later],
  });
  const session = await sessions.startSession(userId, storyline.id);
  await db
    .update(storylineSessions)
    .set({ lastActiveAt: sql`now() - make_interval(mins => ${minutesAgo})` })
    .where(eq(storylineSessions.id, session.id));
  return { storylineId: storyline.id, sessionId: session.id, people };
}

async function tier(personId: string, castTier: CastTier) {
  await db.update(personsTable).set({ castTier }).where(eq(personsTable.id, personId));
}

async function standing(
  userId: string,
  personId: string,
  input: {
    closeness: number;
    line?: string;
    memory?: string;
    lastDelta?: number;
    lastSeenAt?: Date;
  }
) {
  await db.insert(personStandings).values({
    userId,
    personId,
    ...(input.lastSeenAt ? { lastSeenAt: input.lastSeenAt } : {}),
    closeness: input.closeness,
    trust: 50,
    tension: 25,
    line: input.line ?? null,
    memory: input.memory ?? null,
  });
  if (input.lastDelta !== undefined) {
    await db.insert(personStandingChanges).values({
      userId,
      personId,
      source: 'consequence',
      closenessDelta: input.lastDelta,
      trustDelta: 3,
      tensionDelta: -3,
      closenessAfter: input.closeness,
      trustAfter: 50,
      tensionAfter: 25,
    });
  }
}

/** Every key anywhere in a JSON value. */
function keysIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysIn);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [k, ...keysIn(v)]);
  }
  return [];
}

beforeEach(() => {
  mutableEnv.LIFE_SCREEN = 'admins';
  mutableEnv.LIFE_STATE = 'admins';
});

afterEach(async () => {
  broken.read = false;
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

afterAll(async () => {
  Object.assign(mutableEnv, original);
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

describe('GET /api/v1/people', () => {
  it('shows the main cast as your people and the supporting cast around you, never extras', async () => {
    const userId = await makeUser('tiers');
    const s = await story(userId, 'the spare key', {
      met: ['Maya', 'Jordan', 'Barista', 'Sam'],
    });
    await tier(s.people.Maya, 'main');
    await tier(s.people.Jordan, 'supporting');
    await tier(s.people.Barista, 'extra');
    // Sam has not been judged yet.
    const self = (await persons.getOrCreateSelfPerson(userId, 'Blossom')).id;
    await persons.linkPersons(userId, self, s.people.Maya, 'ex');
    await standing(userId, s.people.Jordan, {
      closeness: 66,
      line: 'warming up to you',
      memory: 'you covered for them',
      lastDelta: 4,
    });

    const { life } = await call('tiers');
    expect(names(life?.yourPeople)).toEqual(['Maya']);
    expect(names(life?.aroundYou)).toEqual(['Jordan']);

    const [maya] = life!.yourPeople;
    expect(maya).toEqual({
      person: { id: s.people.Maya, name: 'Maya', isSelf: false },
      relationshipType: 'ex',
      lastSeenIn: 'the spare key',
      // Nothing recorded: the bar starts where an ex starts, with no words.
      standing: {
        cells: cellsFor(baselineFor('ex').closeness),
        line: null,
        remembers: null,
        moved: null,
      },
    });
    expect(life!.aroundYou[0].standing).toEqual({
      cells: 7,
      line: 'warming up to you',
      remembers: 'you covered for them',
      moved: 'closer',
    });
  });

  it('shows the main cast drifted, with the drifting mark, and nobody else', async () => {
    const userId = await makeUser('drift');
    const s = await story(userId, 'the spare key', { met: ['Maya', 'Jordan'] });
    await tier(s.people.Maya, 'main');
    await tier(s.people.Jordan, 'supporting');
    const self = (await persons.getOrCreateSelfPerson(userId, 'Blossom')).id;
    await persons.linkPersons(userId, self, s.people.Maya, 'best friend');
    const twoWeeksAgo = new Date(Date.now() - 14 * 86_400_000);
    // Fourteen days unseen: 11 of drift, from 80 to 69.
    await standing(userId, s.people.Maya, {
      closeness: 80,
      lastDelta: 4,
      lastSeenAt: twoWeeksAgo,
    });
    await standing(userId, s.people.Jordan, {
      closeness: 80,
      lastDelta: 4,
      lastSeenAt: twoWeeksAgo,
    });

    const { life } = await call('drift');
    expect(life!.yourPeople[0].standing).toMatchObject({ cells: 7, moved: 'drifting' });
    expect(life!.aroundYou[0].standing).toMatchObject({ cells: 8, moved: 'closer' });
  });

  it('never says a tier, the cast, or the numbers behind the bar', async () => {
    const userId = await makeUser('words');
    const s = await story(userId, 'the spare key', { met: ['Maya', 'Jordan'] });
    await tier(s.people.Maya, 'main');
    await tier(s.people.Jordan, 'supporting');
    await standing(userId, s.people.Maya, { closeness: 80, line: 'close', lastDelta: -2 });

    const body = await call('words');
    const keys = keysIn(body).map((k) => k.toLowerCase());
    for (const banned of [
      'main',
      'supporting',
      'extra',
      'cast',
      'casttier',
      'tier',
      'trust',
      'tension',
      'closeness',
      'facts',
    ]) {
      expect(keys).not.toContain(banned);
    }
    expect(JSON.stringify(body)).not.toMatch(/"(main|supporting|extra)"/);
    // Closeness 80 is only ever 8 cells: no value anywhere is the 0–100 number.
    const standings = [...body.life!.yourPeople, ...body.life!.aroundYou].map((p) => p.standing);
    expect(standings[0]).toEqual({ cells: 8, line: 'close', remembers: null, moved: 'further' });
    expect(standings.flatMap((s) => Object.values(s))).not.toContain(80);
  });

  it('keeps your people to five', async () => {
    const userId = await makeUser('cap');
    const cast = ['Ana', 'Bea', 'Cal', 'Dee', 'Eli', 'Fox', 'Gus'];
    const s = await story(userId, 'the reunion', { met: cast });
    for (const name of cast) await tier(s.people[name], 'main');

    const { life } = await call('cap');
    expect(life?.yourPeople).toHaveLength(5);
    // The two over it are still shown, around you.
    expect(life?.aroundYou).toHaveLength(2);
    expect(new Set([...names(life?.yourPeople), ...names(life?.aroundYou)])).toEqual(new Set(cast));
  });

  it('includes people met in earlier stories, last seen in the latest story they were met in', async () => {
    const userId = await makeUser('lastseen');
    const first = await story(userId, 'the spare key', { met: ['Maya', 'Theo', 'Jordan'] }, 600);
    // Maya is met again in the newer story; Theo is in it too, but not yet reached.
    await story(
      userId,
      'the wedding',
      {
        met: ['Maya'],
        later: ['Theo'],
        reuse: { Maya: first.people.Maya, Theo: first.people.Theo },
      },
      5
    );
    for (const name of ['Maya', 'Theo']) await tier(first.people[name], 'main');
    await tier(first.people.Jordan, 'supporting');

    const { life } = await call('lastseen');
    const seen = Object.fromEntries(
      [...life!.yourPeople, ...life!.aroundYou].map((p) => [p.person.name, p.lastSeenIn])
    );
    expect(seen).toEqual({
      Maya: 'the wedding',
      Theo: 'the spare key',
      Jordan: 'the spare key',
    });
    // Most recently seen first.
    expect(names(life?.yourPeople)).toEqual(['Maya', 'Theo']);
  });

  it('never shows someone cast in a story but not met in any', async () => {
    const userId = await makeUser('unmet');
    const s = await story(userId, 'the spare key', { met: ['Maya'], later: ['Michael'] });
    await tier(s.people.Maya, 'main');
    await tier(s.people.Michael, 'main');

    const { life } = await call('unmet');
    expect(names(life?.yourPeople)).toEqual(['Maya']);
    expect(life?.aroundYou).toEqual([]);
  });

  it('drops a line or memory naming someone not met in any story, keeping names met in another', async () => {
    const userId = await makeUser('names');
    const first = await story(userId, 'the spare key', { met: ['Maya', 'Jordan'] }, 60);
    // Theo is in the newer story, not yet reached; Jordan was met in the first.
    await story(userId, 'the wedding', {
      met: ['Maya'],
      later: ['Theo'],
      reuse: { Maya: first.people.Maya },
    });
    await tier(first.people.Maya, 'main');
    await tier(first.people.Jordan, 'supporting');
    await standing(userId, first.people.Maya, {
      closeness: 50,
      line: 'jealous of theo',
      memory: 'you lied to Jordan for her',
    });
    await standing(userId, first.people.Jordan, {
      closeness: 40,
      line: 'thinks Maya is trouble',
      memory: 'Theo told them everything',
    });

    const { life } = await call('names');
    expect(life!.yourPeople[0].standing).toMatchObject({
      line: null,
      remembers: 'you lied to Jordan for her',
    });
    expect(life!.aroundYou[0].standing).toMatchObject({
      line: 'thinks Maya is trouble',
      remembers: null,
    });
    expect(JSON.stringify(life)).not.toMatch(/theo/i);
  });

  // A story for two adds nothing of its own to this read: the other player's
  // character is the reader's own person row, so the isolation that matters is
  // that no row of another user is read.
  it("keeps two players' rows apart, as in a story for two: only the reader's own people and standings", async () => {
    const a = await makeUser('duet_a');
    const b = await makeUser('duet_b');
    // Each side has the other player as a character: their own person row.
    const sideA = await story(a, 'the duet', { met: ['Rio'] });
    const sideB = await story(b, 'the duet', { met: ['Blossom A', 'Kit'] });
    await tier(sideA.people.Rio, 'main');
    await tier(sideB.people['Blossom A'], 'main');
    await tier(sideB.people.Kit, 'supporting');
    await standing(a, sideA.people.Rio, { closeness: 70, line: 'on your side' });
    await standing(b, sideB.people['Blossom A'], {
      closeness: 10,
      line: 'b side secret',
      memory: 'b side memory',
    });

    const { life } = await call('duet_a');
    expect(names(life?.yourPeople)).toEqual(['Rio']);
    expect(life?.aroundYou).toEqual([]);
    expect(life!.yourPeople[0].standing).toMatchObject({ cells: 7, line: 'on your side' });
    const text = JSON.stringify(life);
    expect(text).not.toContain('b side');
    expect(text).not.toContain(sideB.people['Blossom A']);
    expect(text).not.toContain(sideB.people.Kit);
  });

  it('gives a guest nothing', async () => {
    mutableEnv.LIFE_SCREEN = 'on';
    mutableEnv.LIFE_STATE = 'on';
    const userId = await makeUser('guest', 'player', true);
    const s = await story(userId, 'the first story', { met: ['Maya'] });
    await tier(s.people.Maya, 'main');

    expect(await call('guest')).toEqual({ life: null });
  });

  it('after a ChatGPT story is deleted, shows only who stays and was met in another story', async () => {
    const userId = await makeUser('deleted');
    const [template] = await db
      .insert(storyTemplates)
      .values({ origin: 'chatgpt', userId, status: 'ready', content: { title: 'x' } as never })
      .returning({ id: storyTemplates.id });
    // The ChatGPT story brought Rafe and Quinn; Maya was met there and in another story.
    const own = await story(userId, 'from chatgpt', { met: ['Rafe', 'Maya', 'Quinn'] }, 5);
    await db
      .update(storylinesTable)
      .set({ templateId: template.id })
      .where(eq(storylinesTable.id, own.storylineId));
    // Quinn is also cast in the other story, but not yet met there.
    await story(
      userId,
      'the spare key',
      {
        met: ['Maya'],
        later: ['Quinn'],
        reuse: { Maya: own.people.Maya, Quinn: own.people.Quinn },
      },
      60
    );
    for (const name of ['Rafe', 'Maya', 'Quinn']) await tier(own.people[name], 'main');

    const before = await call('deleted');
    expect(new Set(names(before.life?.yourPeople))).toEqual(new Set(['Rafe', 'Maya', 'Quinn']));
    expect(before.life!.yourPeople.find((p) => p.person.name === 'Maya')?.lastSeenIn).toBe(
      'from chatgpt'
    );

    expect(await deleteStory(userId, template.id)).toBe(true);

    const after = await call('deleted');
    // Rafe went with his story; Quinn stays in the account (cast in another
    // story) but was never met there; Maya stays, last seen where she still is.
    expect(names(after.life?.yourPeople)).toEqual(['Maya']);
    expect(after.life!.yourPeople[0].lastSeenIn).toBe('the spare key');
    expect(after.life?.aroundYou).toEqual([]);
  });

  it('is an empty life for a covered reader with nobody yet', async () => {
    await makeUser('empty');
    expect(await call('empty')).toEqual({ life: { yourPeople: [], aroundYou: [] } });
  });

  it('reads as nothing shown when the read fails, logging only a code', async () => {
    const userId = await makeUser('broken');
    const s = await story(userId, 'the spare key', { met: ['Maya'] });
    await tier(s.people.Maya, 'main');
    broken.read = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await call('broken')).toEqual({ life: null });
    expect(warn).toHaveBeenCalledWith(JSON.stringify({ event: 'life_screen_failed', as: 'XX' }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Maya');
    warn.mockRestore();
  });
});

describe('the switches', () => {
  async function seeded(name: string, role: 'admin' | 'player') {
    const userId = await makeUser(name, role);
    const s = await story(userId, 'the spare key', { met: ['Maya'] });
    await tier(s.people.Maya, 'main');
  }

  it.each([
    // LIFE_SCREEN, LIFE_STATE, admin shown, player shown
    ['admins', 'admins', true, false],
    ['admins', 'on', true, false],
    ['on', 'admins', true, false],
    ['on', 'on', true, true],
    ['off', 'on', false, false],
    ['on', 'off', false, false],
    ['admins', 'off', false, false],
  ] as const)(
    'LIFE_SCREEN=%s, LIFE_STATE=%s: admin %s, player %s',
    async (screen, state, admin, player) => {
      mutableEnv.LIFE_SCREEN = screen;
      mutableEnv.LIFE_STATE = state;
      await seeded('sw_admin', 'admin');
      await seeded('sw_player', 'player');

      expect(lifeScreenCovers(true, screen, state)).toBe(admin);
      expect(lifeScreenCovers(false, screen, state)).toBe(player);
      const forAdmin = await call('sw_admin');
      const forPlayer = await call('sw_player');
      expect(forAdmin.life === null).toBe(!admin);
      expect(forPlayer.life === null).toBe(!player);
      if (admin) expect(names(forAdmin.life?.yourPeople)).toEqual(['Maya']);
      if (player) expect(names(forPlayer.life?.yourPeople)).toEqual(['Maya']);
    }
  );
});
