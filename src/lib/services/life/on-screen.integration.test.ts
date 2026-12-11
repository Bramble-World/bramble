import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq, inArray } from 'drizzle-orm';

/**
 * Standing on screen (life state, unit 3), through the real handlers against a
 * real database and the fake model: `standing` on the current story's cast and
 * on a person, and `remembered` on a beat. Who is shown it, who isn't, and what
 * never leaves the server.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake' } };
});
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
/** `after()` runs at once and is kept, so a test can wait for the consequences it settles. */
const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));

/**
 * Failures injected into reads only standing on screen makes on these routes:
 * the current playthrough (cast, person) and the met-cut (a beat's note).
 */
const broken = vi.hoisted(() => ({ current: false, met: false }));
vi.mock('@/lib/services/sessions/sessions.reader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/sessions/sessions.reader')>();
  return {
    ...actual,
    currentPlaythrough: (userId: string) => {
      if (broken.current) throw new Error('boom: Maya said something');
      return actual.currentPlaythrough(userId);
    },
  };
});
vi.mock('@/lib/services/timeline/timeline.reader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/timeline/timeline.reader')>();
  return {
    ...actual,
    charactersMetUpTo: (storylineId: string, order: number) => {
      if (broken.met) throw new Error('boom: Maya said something');
      return actual.charactersMetUpTo(storylineId, order);
    },
  };
});

const { env } = await import('@/env');
const { db } = await import('@/index');
const {
  personFacts,
  personStandingChanges,
  personStandings,
  storylines: storylinesTable,
  storylineSessions,
  storyTurns,
  users,
} = await import('@/db/schema/tables');
const schemaTables = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const timeline = await import('@/lib/services/timeline/timeline.service');
const { getGenerator } = await import('@/lib/ai');
const { NOTHING_ABOUT_THE_READER, registerFixtures } = await import('@/lib/ai/fixtures');
const { turnPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { lifeConsequencePrompt } = await import('@/lib/ai/prompts/consequence.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { baselineFor } = await import('@/lib/life/standing');
const { cellsFor } = await import('@/lib/life/on-screen');
const { standingOnScreenCovers, lateRememberedTiming } = await import('./on-screen.service');
const sessionWriter = await import('@/lib/services/sessions/sessions.writer');

const personRoute = await import('@/app/api/v1/people/[personId]/route');
const storylineRoute = await import('@/app/api/v1/storylines/[storylineId]/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');

const ADMIN = 'user_onscreen_admin';
const PLAYER = 'user_onscreen_player';
const PARTNER = 'user_onscreen_partner';
const EVERYONE = [ADMIN, PLAYER, PARTNER];

const get = (path: string) => new Request(`http://api.test${path}`);
const post = (path: string, body?: unknown) =>
  new Request(`http://api.test${path}`, {
    method: 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

const as = (clerkId: string) =>
  auth.requireCurrentUser.mockImplementation(async () => {
    const user = await userReader.getUserByClerkId(clerkId);
    if (!user) throw new Error(`test fixture: no user for ${clerkId}`);
    return user;
  });

type Story = {
  userId: string;
  storylineId: string;
  selfPersonId: string;
  maya: { personId: string; characterId: string };
  jordan: { personId: string; characterId: string };
  michael: { personId: string; characterId: string };
};
const story: Record<string, Story> = {};

/**
 * Maya (the reader's ex) and Jordan are in the first beat, so they're met from
 * the start; Michael only in the last, which the playhead never reaches here.
 */
async function seedStory(clerkId: string, role: 'admin' | 'player'): Promise<Story> {
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@onscreen.local`, role })
    .returning({ id: users.id });
  const userId = user.id;
  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const jordan = await persons.createPerson(userId, { name: 'Jordan' });
  const michael = await persons.createPerson(userId, { name: 'Michael' });
  await persons.linkPersons(userId, self.id, maya.id, 'your ex');
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  const c = await storylines.castCharacter(userId, storyline.id, jordan.id);
  const d = await storylines.castCharacter(userId, storyline.id, michael.id);
  // Maya is the reader's ex in this story; Jordan is nothing in particular.
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id, c.id],
  });
  // The playhead moves along the script as beats are played: Michael comes
  // well after any beat these tests reach.
  for (const n of [1, 2, 3, 4, 5, 6]) {
    await timeline.appendEvent(userId, storyline.id, {
      origin: 'extracted',
      title: `The long week, day ${n}`,
      description: 'Nothing much happened.',
      participantCharacterIds: [a.id, b.id],
    });
  }
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'The offer',
    description: 'Michael names a number.',
    participantCharacterIds: [a.id, d.id],
  });
  return {
    userId,
    storylineId: storyline.id,
    selfPersonId: self.id,
    maya: { personId: maya.id, characterId: b.id },
    jordan: { personId: jordan.id, characterId: c.id },
    michael: { personId: michael.id, characterId: d.id },
  };
}

/** What the next decision changes, per person; read by the life consequence prompt. */
type Move = { closeness?: number; line?: string; memory?: string; facts?: string[] };
let moves: Partial<Record<'maya' | 'jordan' | 'michael', Move>> = {};
let movesFor: Story;

const fake = getGenerator() as import('@/lib/ai').FakeGenerator;
const lifeConsequenceFixture = () => ({
  aboutReader: NOTHING_ABOUT_THE_READER,
  events: [],
  contextEntries: [],
  relationshipStates: [],
  standing: Object.entries(moves).map(([who, move]) => ({
    characterId: shortId(movesFor[who as 'maya'].characterId),
    closeness: move.closeness ?? null,
    trust: 7,
    tension: -7,
    line: move.line ?? null,
    memory: move.memory ?? null,
    facts: move.facts ?? [],
  })),
});
fake.register(lifeConsequencePrompt, lifeConsequenceFixture);

async function drainAfterWork() {
  await Promise.allSettled(afterWork.splice(0));
}

async function wipe() {
  await drainAfterWork();
  await db.delete(users).where(inArray(users.clerkId, EVERYONE));
}

beforeEach(async () => {
  await wipe();
  vi.clearAllMocks();
  // Any beat a test wrote for itself is put back: the defaults, then this file's own.
  registerFixtures(fake);
  fake.register(lifeConsequencePrompt, lifeConsequenceFixture);
  env.STANDING_ON_SCREEN = 'admins';
  env.LIFE_STATE = 'admins';
  broken.current = false;
  broken.met = false;
  moves = {};
  story.admin = await seedStory(ADMIN, 'admin');
  story.player = await seedStory(PLAYER, 'player');
  story.partner = await seedStory(PARTNER, 'admin');
  movesFor = story.admin;
});

afterAll(wipe);

async function castOf(s: Story) {
  const response = await storylineRoute.GET(
    get(`/api/v1/storylines/${s.storylineId}`),
    ctx({ storylineId: s.storylineId })
  );
  expect(response.status).toBe(200);
  const raw = await response.text();
  return { raw, cast: JSON.parse(raw).storyline.cast as Array<Record<string, unknown>> };
}

async function personOf(personId: string) {
  const response = await personRoute.GET(get(`/api/v1/people/${personId}`), ctx({ personId }));
  return { status: response.status, raw: await response.text() };
}

const named = (cast: Array<Record<string, unknown>>, name: string) =>
  cast.find((p) => p.name === name);

async function recordStanding(
  s: Story,
  personId: string,
  row: { closeness: number; line?: string; memory?: string }
) {
  await db.insert(personStandings).values({
    userId: s.userId,
    personId,
    closeness: row.closeness,
    trust: 11,
    tension: 93,
    line: row.line ?? null,
    memory: row.memory ?? null,
  });
}

/** Plays one beat through the turn route and returns it. */
async function playBeat(sessionId: string) {
  const response = await turnRoute.POST(
    post(`/api/v1/sessions/${sessionId}/turn`),
    ctx({ sessionId })
  );
  expect(response.status).toBe(200);
  const raw = await response.text();
  return { raw, turn: JSON.parse(raw).turn };
}

async function answer(sessionId: string, turn: { id: string; choices: { id: string }[] }) {
  // Whatever the previous beat left to settle, settled first, as a reader
  // reading the beat would give it time to.
  await drainAfterWork();
  const response = await answerRoute.POST(
    post(`/api/v1/sessions/${sessionId}/answer`, {
      turnId: turn.id,
      choiceId: turn.choices[0].id,
    }),
    ctx({ sessionId })
  );
  expect(response.status).toBe(200);
}

describe('who is shown standings', () => {
  it('is STANDING_ON_SCREEN, only where LIFE_STATE covers the player too', () => {
    expect(standingOnScreenCovers(true, 'admins', 'admins')).toBe(true);
    expect(standingOnScreenCovers(false, 'admins', 'admins')).toBe(false);
    expect(standingOnScreenCovers(false, 'on', 'on')).toBe(true);
    expect(standingOnScreenCovers(false, 'on', 'admins')).toBe(false);
    expect(standingOnScreenCovers(true, 'on', 'off')).toBe(false);
    expect(standingOnScreenCovers(true, 'off', 'on')).toBe(false);
    expect(standingOnScreenCovers(false, 'admins', 'on')).toBe(false);
  });
});

describe('standing on the current story’s cast', () => {
  it('before any choice: the relationship’s baseline bar and no words', async () => {
    as(ADMIN);
    await sessions.startSession(story.admin.userId, story.admin.storylineId);

    const { cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')!.standing).toEqual({
      cells: cellsFor(baselineFor('your ex').closeness),
      line: null,
      remembers: null,
      moved: null,
    });
    // Nothing recorded about what Jordan is: the neutral start.
    expect(named(cast, 'Jordan')!.standing).toEqual({
      cells: cellsFor(baselineFor(null).closeness),
      line: null,
      remembers: null,
      moved: null,
    });
    // The reader has no standing, and Michael isn't met.
    expect(named(cast, 'Blossom')!.standing).toBeUndefined();
    expect(named(cast, 'Michael')).toBeUndefined();
  });

  it('once recorded: the bar, the line and what they remember, and nothing else', async () => {
    as(ADMIN);
    await sessions.startSession(story.admin.userId, story.admin.storylineId);
    await recordStanding(story.admin, story.admin.maya.personId, {
      closeness: 72,
      line: 'warming to you again',
      memory: 'you came to the party',
    });
    await db.insert(personFacts).values({
      userId: story.admin.userId,
      personId: story.admin.maya.personId,
      source: 'consequence',
      content: 'you still want the house',
    });

    const { raw, cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')!.standing).toEqual({
      cells: 7,
      line: 'warming to you again',
      remembers: 'you came to the party',
      moved: null,
    });
    // Facts and the scales behind the bar never leave the server.
    expect(raw).not.toContain('you still want the house');
    for (const key of ['closeness', 'trust', 'tension', 'facts', 'knows', '"72"', ':72', ':93']) {
      expect(raw).not.toContain(key);
    }
  });

  it('drops a line or memory naming someone not yet met, keeping the bar', async () => {
    as(ADMIN);
    await sessions.startSession(story.admin.userId, story.admin.storylineId);
    await recordStanding(story.admin, story.admin.maya.personId, {
      closeness: 20,
      line: 'hurt you took michael’s side',
      memory: 'you lied to michael for her',
    });

    const { raw, cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')!.standing).toEqual({
      cells: 2,
      line: null,
      remembers: null,
      moved: null,
    });
    expect(raw.toLowerCase()).not.toContain('michael');
  });

  it('is only on the story the reader is in now', async () => {
    as(ADMIN);
    const earlier = await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const other = await storylines.createStoryline(story.admin.userId, {
      title: 'Another story',
      sourceSurface: 'imessage',
    });
    await storylines.markStatus(story.admin.userId, other.id, 'ready');
    await sessions.startSession(story.admin.userId, other.id);
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: new Date(Date.now() - 60_000) })
      .where(eq(storylineSessions.id, earlier.id));

    const { cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')).toBeDefined();
    expect(named(cast, 'Maya')!.standing).toBeUndefined();
  });

  it('follows the switches: admins only by default, everyone with `on`, nobody with `off`', async () => {
    for (const s of [story.admin, story.player]) {
      await sessions.startSession(s.userId, s.storylineId);
    }

    as(PLAYER);
    expect(named((await castOf(story.player)).cast, 'Maya')!.standing).toBeUndefined();

    env.STANDING_ON_SCREEN = 'on';
    env.LIFE_STATE = 'on';
    expect(named((await castOf(story.player)).cast, 'Maya')!.standing).toBeDefined();

    // On for standing, but life state not covering the player: nothing to show.
    env.LIFE_STATE = 'admins';
    expect(named((await castOf(story.player)).cast, 'Maya')!.standing).toBeUndefined();

    env.STANDING_ON_SCREEN = 'off';
    env.LIFE_STATE = 'on';
    as(ADMIN);
    expect(named((await castOf(story.admin)).cast, 'Maya')!.standing).toBeUndefined();
  });
});

describe('which way the bar last moved', () => {
  it('is the latest recorded change’s closeness, in this story, on the cast and the person', async () => {
    as(ADMIN);
    movesFor = story.admin;
    const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const one = await playBeat(session.id);
    moves = { maya: { closeness: 6 }, jordan: { closeness: -3 } };
    await answer(session.id, one.turn);
    const two = await playBeat(session.id);
    await drainAfterWork();

    let { cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')!.standing).toMatchObject({ moved: 'closer' });
    expect(named(cast, 'Jordan')!.standing).toMatchObject({ moved: 'further' });
    expect(
      JSON.parse((await personOf(story.admin.jordan.personId)).raw).person.standing.moved
    ).toBe('further');

    // A later change that leaves closeness alone: the bar says nothing moved.
    moves = { maya: { line: 'thinking it over' } };
    await answer(session.id, two.turn);
    await playBeat(session.id);
    await drainAfterWork();
    ({ cast } = await castOf(story.admin));
    expect(named(cast, 'Maya')!.standing).toMatchObject({ moved: null, line: 'thinking it over' });
    expect(named(cast, 'Jordan')!.standing).toMatchObject({ moved: 'further' });
  });

  it('ignores changes from another story', async () => {
    as(ADMIN);
    await sessions.startSession(story.admin.userId, story.admin.storylineId);
    await recordStanding(story.admin, story.admin.maya.personId, { closeness: 40 });
    const other = await storylines.createStoryline(story.admin.userId, {
      title: 'Before',
      sourceSurface: 'imessage',
    });
    await db.insert(personStandingChanges).values({
      userId: story.admin.userId,
      personId: story.admin.maya.personId,
      storylineId: other.id,
      source: 'consequence',
      closenessDelta: 9,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 40,
      trustAfter: 50,
      tensionAfter: 25,
    });
    const { cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')!.standing).toMatchObject({ cells: 4, moved: null });
  });
});

describe('standing on a person', () => {
  it('is on someone met in the current story, never on the unmet or the reader', async () => {
    as(ADMIN);
    await sessions.startSession(story.admin.userId, story.admin.storylineId);
    await recordStanding(story.admin, story.admin.maya.personId, {
      closeness: 55,
      line: 'still a bit hurt',
    });
    await recordStanding(story.admin, story.admin.michael.personId, {
      closeness: 90,
      line: 'about to make you an offer',
    });

    const maya = await personOf(story.admin.maya.personId);
    expect(JSON.parse(maya.raw).person.standing).toEqual({
      cells: 6,
      line: 'still a bit hurt',
      remembers: null,
      moved: null,
    });
    const michael = await personOf(story.admin.michael.personId);
    expect(michael.status).toBe(200);
    expect(JSON.parse(michael.raw).person.standing).toBeUndefined();
    expect(michael.raw).not.toContain('about to make you an offer');
    const self = await personOf(story.admin.selfPersonId);
    expect(JSON.parse(self.raw).person.standing).toBeUndefined();
  });

  it('is nobody’s before they have a story', async () => {
    as(ADMIN);
    const maya = await personOf(story.admin.maya.personId);
    expect(JSON.parse(maya.raw).person.standing).toBeUndefined();
  });

  it('never reads another player’s people or standings', async () => {
    // Both sides of a story for two, each with their own Maya and their own
    // standings: each player only ever sees their own.
    for (const s of [story.admin, story.partner]) {
      await sessions.startSession(s.userId, s.storylineId);
    }
    await recordStanding(story.partner, story.partner.maya.personId, {
      closeness: 95,
      line: 'the partner’s maya adores them',
      memory: 'the partner’s secret',
    });

    as(ADMIN);
    const { raw, cast } = await castOf(story.admin);
    expect(raw).not.toContain('adores');
    expect(raw).not.toContain('secret');
    expect(named(cast, 'Maya')!.standing).toEqual({
      cells: cellsFor(baselineFor('your ex').closeness),
      line: null,
      remembers: null,
      moved: null,
    });
    expect((await personOf(story.partner.maya.personId)).status).toBe(404);
  });
});

describe('remembered on a beat', () => {
  /**
   * Three beats: the first decision settles after the second beat is sent, so
   * the third beat is the one that says who will remember it.
   */
  async function playToThirdBeat(s: Story, first: typeof moves) {
    as(s === story.admin ? ADMIN : s === story.partner ? PARTNER : PLAYER);
    movesFor = s;
    const session = await sessions.startSession(s.userId, s.storylineId);
    const one = await playBeat(session.id);
    moves = first;
    await answer(session.id, one.turn);
    const two = await playBeat(session.id);
    // The first decision is settled after this beat: it isn't this beat's.
    await drainAfterWork();
    moves = {};
    await answer(session.id, two.turn);
    const three = await playBeat(session.id);
    return { session, one, two, three };
  }

  it('arrives with the next beat after the decision settled, and reads the same again', async () => {
    const { session, one, two, three } = await playToThirdBeat(story.admin, {
      maya: { closeness: 6, memory: 'you told her the truth', facts: ['knows about the key'] },
    });

    expect(one.turn.remembered).toEqual([]);
    expect(two.turn.remembered).toEqual([]);
    expect(three.turn.remembered).toEqual([
      {
        person: { id: story.admin.maya.personId, name: 'Maya', isSelf: false },
        memory: 'you told her the truth',
        turnId: one.turn.id,
        moved: 'closer',
      },
    ]);
    expect(three.raw).not.toContain('about the key');

    const resumed = await sessionRoute.GET(
      get(`/api/v1/sessions/${session.id}`),
      ctx({ sessionId: session.id })
    );
    const body = await resumed.json();
    expect(body.session.turn.remembered).toEqual(three.turn.remembered);
    // Never on the beats already answered.
    for (const entry of body.session.history) expect(entry.turn.remembered).toBeUndefined();
  });

  it('says nothing for a small move with no new memory, and a 5 either way counts', async () => {
    const small = await playToThirdBeat(story.admin, { maya: { closeness: 4 } });
    expect(small.three.turn.remembered).toEqual([]);

    await db.delete(storylineSessions).where(eq(storylineSessions.userId, story.admin.userId));
    await db.delete(personStandings).where(eq(personStandings.userId, story.admin.userId));
    const drop = await playToThirdBeat(story.admin, { maya: { closeness: -5 } });
    expect(drop.three.turn.remembered).toEqual([
      {
        person: { id: story.admin.maya.personId, name: 'Maya', isSelf: false },
        memory: null,
        turnId: drop.one.turn.id,
        moved: 'further',
      },
    ]);
  });

  it('is one person at most, a new memory first', async () => {
    const { three } = await playToThirdBeat(story.admin, {
      maya: { closeness: 9 },
      jordan: { closeness: 1, memory: 'you remembered his birthday' },
    });
    expect(three.turn.remembered).toHaveLength(1);
    expect(three.turn.remembered[0].person.name).toBe('Jordan');
  });

  it('never names someone not yet met', async () => {
    const unmet = await playToThirdBeat(story.admin, {
      michael: { closeness: 10, memory: 'you turned down the offer' },
    });
    const met = await sessions.getSession(story.admin.userId, unmet.session.id);
    expect(met.playheadOrder).toBeGreaterThan(0);
    expect(unmet.three.turn.remembered).toEqual([]);
    expect(unmet.three.raw.toLowerCase()).not.toContain('michael');

    await db.delete(storylineSessions).where(eq(storylineSessions.userId, story.admin.userId));
    await db.delete(personStandings).where(eq(personStandings.userId, story.admin.userId));
    // A memory naming him is no memory: a small move alone isn't worth telling…
    const naming = await playToThirdBeat(story.admin, {
      maya: { closeness: 2, memory: 'you chose michael over her' },
    });
    expect(naming.three.turn.remembered).toEqual([]);
    expect(naming.three.raw.toLowerCase()).not.toContain('michael');

    // …and a big one is told without the words.
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, story.admin.userId));
    await db.delete(personStandings).where(eq(personStandings.userId, story.admin.userId));
    const big = await playToThirdBeat(story.admin, {
      maya: { closeness: -8, memory: 'you chose michael over her' },
      jordan: { closeness: 5 },
    });
    expect(big.three.turn.remembered).toEqual([
      {
        person: { id: story.admin.maya.personId, name: 'Maya', isSelf: false },
        memory: null,
        turnId: big.one.turn.id,
        moved: 'further',
      },
    ]);
    expect(big.three.raw.toLowerCase()).not.toContain('michael');
  });

  it('is left off for a player the switches don’t cover', async () => {
    env.LIFE_STATE = 'on';
    const player = await playToThirdBeat(story.player, { maya: { closeness: 8 } });
    expect(player.three.turn).not.toHaveProperty('remembered');
    // Life state still recorded it; it just isn't shown.
    const changes = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.userId, story.player.userId));
    expect(changes).toHaveLength(1);

    env.STANDING_ON_SCREEN = 'off';
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, story.admin.userId));
    const admin = await playToThirdBeat(story.admin, { maya: { closeness: 8 } });
    expect(admin.three.turn).not.toHaveProperty('remembered');
  });

  it('only ever carries the reader’s own decisions', async () => {
    // The other side of a story for two plays the same beats and moves its own
    // Maya; the reader's beat says nothing about it.
    const partner = await playToThirdBeat(story.partner, {
      maya: { closeness: 10, memory: 'the partner kept her secret' },
    });
    expect(partner.three.turn.remembered).toHaveLength(1);

    const mine = await playToThirdBeat(story.admin, {});
    expect(mine.three.turn.remembered).toEqual([]);
    expect(mine.three.raw).not.toContain('partner');
  });
});

describe('when standing can’t be read', () => {
  it('leaves it off and answers as usual, logging ids and codes only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      as(ADMIN);
      const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
      broken.current = true;
      const { cast } = await castOf(story.admin);
      expect(named(cast, 'Maya')).toBeDefined();
      expect(named(cast, 'Maya')).not.toHaveProperty('standing');
      const maya = await personOf(story.admin.maya.personId);
      expect(maya.status).toBe(200);
      expect(JSON.parse(maya.raw).person).not.toHaveProperty('standing');
      broken.current = false;

      // A beat with something to tell, whose note can't be read.
      movesFor = story.admin;
      const one = await playBeat(session.id);
      moves = { maya: { closeness: 9, memory: 'you told her' } };
      await answer(session.id, one.turn);
      const two = await playBeat(session.id);
      await drainAfterWork();
      moves = {};
      await answer(session.id, two.turn);
      broken.met = true;
      const three = await playBeat(session.id);
      expect(three.turn).not.toHaveProperty('remembered');
      const resumed = await sessionRoute.GET(
        get(`/api/v1/sessions/${session.id}`),
        ctx({ sessionId: session.id })
      );
      expect(resumed.status).toBe(200);
      expect((await resumed.json()).session.turn).not.toHaveProperty('remembered');

      const logged = warn.mock.calls.map((call) => String(call[0]));
      const failures = logged.filter((line) => line.includes('standing_on_screen_failed'));
      expect(failures.length).toBeGreaterThanOrEqual(3);
      for (const line of failures) expect(line).not.toContain('Maya');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('which playthrough', () => {
  it('shows the cast’s standing only from the playthrough the reader is in now', async () => {
    as(ADMIN);
    // An earlier playthrough of this story is the reader's current one; the
    // cast is shown from the newer one, so it carries no standing.
    const current = await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const replay = await sessions.resumeOrStart(story.admin.userId, story.admin.storylineId, 'new');
    expect(replay.id).not.toBe(current.id);
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: new Date(Date.now() - 60_000) })
      .where(eq(storylineSessions.id, replay.id));
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: new Date() })
      .where(eq(storylineSessions.id, current.id));

    const { cast } = await castOf(story.admin);
    expect(named(cast, 'Maya')).toBeDefined();
    expect(named(cast, 'Maya')).not.toHaveProperty('standing');
  });
});

describe('drift (stage 2, unit 1)', () => {
  const { persons: personsTable } = schemaTables;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

  async function changesOf(personId: string) {
    return db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.personId, personId))
      .orderBy(asc(personStandingChanges.createdAt));
  }

  it('shows the main cast drifted and drifting, writes the drift down when they are seen, then the choice', async () => {
    as(ADMIN);
    const s = story.admin;
    movesFor = s;
    await db
      .update(personsTable)
      .set({ castTier: 'main' })
      .where(eq(personsTable.id, s.maya.personId));
    // Jordan is supporting: never drifts, but is seen.
    await db
      .update(personsTable)
      .set({ castTier: 'supporting' })
      .where(eq(personsTable.id, s.jordan.personId));
    // Twelve days unseen: nine days past the grace period, so 9 of drift (an
    // ex's floor is 20, the cap 15).
    await db.insert(personStandings).values([
      {
        userId: s.userId,
        personId: s.maya.personId,
        closeness: 40,
        trust: 50,
        tension: 25,
        lastSeenAt: daysAgo(12),
      },
      {
        userId: s.userId,
        personId: s.jordan.personId,
        closeness: 50,
        trust: 50,
        tension: 25,
        lastSeenAt: daysAgo(12),
      },
    ]);
    const session = await sessions.startSession(s.userId, s.storylineId);

    let { cast } = await castOf(s);
    expect(named(cast, 'Maya')!.standing).toMatchObject({ cells: 3, moved: 'drifting' });
    expect(named(cast, 'Jordan')!.standing).toMatchObject({ cells: 5, moved: null });
    expect(JSON.parse((await personOf(s.maya.personId)).raw).person.standing).toMatchObject({
      cells: 3,
      moved: 'drifting',
    });

    // The beat writer and the consequence step are shown her drifted.
    const one = await playBeat(session.id);
    moves = { maya: { closeness: 2 } };
    const before = Date.now();
    await answer(session.id, one.turn);
    await playBeat(session.id);
    await drainAfterWork();

    // Written down first, then the choice on the drifted value: it adds up.
    const mayaChanges = await changesOf(s.maya.personId);
    expect(mayaChanges.map((c) => [c.source, c.closenessDelta, c.closenessAfter])).toEqual([
      ['drift', -9, 31],
      ['consequence', 2, 33],
    ]);
    expect(mayaChanges[0].turnId).toBe(one.turn.id);
    expect(mayaChanges[0].trustDelta).toBe(0);
    const [maya] = await db
      .select()
      .from(personStandings)
      .where(eq(personStandings.personId, s.maya.personId));
    expect(maya.closeness).toBe(33);
    expect(maya.closeness).toBe(40 + mayaChanges.reduce((sum, c) => sum + c.closenessDelta, 0));
    expect(maya.lastSeenAt.getTime()).toBeGreaterThanOrEqual(before - 1000);

    // Jordan wasn't moved, but was seen in the beat: no change, seen now.
    expect(await changesOf(s.jordan.personId)).toEqual([]);
    const [jordan] = await db
      .select()
      .from(personStandings)
      .where(eq(personStandings.personId, s.jordan.personId));
    expect(jordan.closeness).toBe(50);
    expect(jordan.lastSeenAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // Michael isn't met yet, and has no standing: none is made.
    expect(
      await db
        .select()
        .from(personStandings)
        .where(eq(personStandings.personId, s.michael.personId))
    ).toEqual([]);

    // A choice moved her since: the bar shows the choice, not drifting.
    ({ cast } = await castOf(s));
    expect(named(cast, 'Maya')!.standing).toMatchObject({ cells: 3, moved: 'closer' });
  });

  it('marks seen only who was in the beat, not everyone met earlier in the story', async () => {
    as(ADMIN);
    const s = story.admin;
    // Jordan is only in the first scene; Maya in every one.
    const old = daysAgo(2);
    // Every beat is Maya's texts. The default beat texts from the first of the
    // met cast on an even seed (a hash of the session's ids), and the cast is
    // in casting order, ties by name: when Maya and Jordan were cast in the
    // same millisecond, Jordan came first, texted the second beat about half
    // the time, and was rightly seen in it.
    fake.register(turnPrompt, ({ vars }) => {
      const maya = vars.storyline.characters.find((c) => c.id === s.maya.characterId)!;
      return {
        isEnding: false,
        headline: 'Maya just texted you.',
        surfaceKind: 'imessage_notifications' as const,
        clockTime: '1:47',
        dateLabel: null,
        notifications: [{ senderCharacterId: shortId(maya.id), text: 'are you up' }],
        narrative: 'You read it twice.',
        replyLater: 'none' as const,
        blockedByCharacterId: null,
        choices: [
          { label: 'Text back', description: null, reply: 'yeah' },
          { label: 'Leave it', description: null, reply: null },
        ],
      };
    });
    await db.insert(personStandings).values(
      [s.maya.personId, s.jordan.personId].map((personId) => ({
        userId: s.userId,
        personId,
        closeness: 50,
        trust: 50,
        tension: 25,
        lastSeenAt: old,
      }))
    );
    const session = await sessions.startSession(s.userId, s.storylineId);
    const one = await playBeat(session.id);
    await answer(session.id, one.turn);
    const two = await playBeat(session.id);
    await drainAfterWork();
    // The first beat was written on the first scene: both were in it.
    await db
      .update(personStandings)
      .set({ lastSeenAt: old })
      .where(eq(personStandings.userId, s.userId));
    await answer(session.id, two.turn);
    await playBeat(session.id);
    await drainAfterWork();

    const seenAt = async (personId: string) =>
      (
        await db
          .select({ at: personStandings.lastSeenAt })
          .from(personStandings)
          .where(eq(personStandings.personId, personId))
      )[0].at.getTime();
    expect(await seenAt(s.maya.personId)).toBeGreaterThan(old.getTime() + 60_000);
    expect(await seenAt(s.jordan.personId)).toBe(old.getTime());
  });

  it('writes the drift down when someone drifted is seen and no choice moves them', async () => {
    as(ADMIN);
    const s = story.admin;
    await db
      .update(personsTable)
      .set({ castTier: 'main' })
      .where(eq(personsTable.id, s.maya.personId));
    await db.insert(personStandings).values({
      userId: s.userId,
      personId: s.maya.personId,
      closeness: 40,
      trust: 50,
      tension: 25,
      lastSeenAt: daysAgo(10),
    });
    const session = await sessions.startSession(s.userId, s.storylineId);
    const one = await playBeat(session.id);
    await answer(session.id, one.turn);
    await playBeat(session.id);
    await drainAfterWork();

    expect((await changesOf(s.maya.personId)).map((c) => [c.source, c.closenessDelta])).toEqual([
      ['drift', -7],
    ]);
    const [maya] = await db
      .select()
      .from(personStandings)
      .where(eq(personStandings.personId, s.maya.personId));
    expect(maya.closeness).toBe(33);
    // Nothing has moved her since: still drifting, and no longer drifting further.
    const { cast } = await castOf(s);
    expect(named(cast, 'Maya')!.standing).toMatchObject({ cells: 3, moved: 'drifting' });
  });
});

describe('the baseline', () => {
  it('starts where the first recorded standing will: from the story’s relationship', async () => {
    as(ADMIN);
    // Jordan is linked to the reader as a best friend, but not in this story:
    // the consequence step would start him neutral, so the bar does too.
    await persons.linkPersons(
      story.admin.userId,
      story.admin.selfPersonId,
      story.admin.jordan.personId,
      'best friend'
    );
    await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const { cast } = await castOf(story.admin);
    expect(named(cast, 'Jordan')!.standing).toMatchObject({
      cells: cellsFor(baselineFor(null).closeness),
    });
    expect(named(cast, 'Maya')!.standing).toMatchObject({
      cells: cellsFor(baselineFor('your ex').closeness),
    });
  });
});

/** A streamed beat, read to its end: each event, when it came, and when the stream closed. */
async function streamBeat(sessionId: string) {
  const started = Date.now();
  const response = await turnRoute.POST(
    new Request(`http://api.test/api/v1/sessions/${sessionId}/turn`, {
      method: 'POST',
      headers: { accept: 'text/event-stream' },
    }),
    ctx({ sessionId })
  );
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: Array<{ event: string; data: Record<string, unknown>; atMs: number }> = [];
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(chunk)![1];
      const data = JSON.parse(/^data: (.*)$/m.exec(chunk)![1]);
      events.push({ event, data, atMs: Date.now() - started });
    }
  }
  const named = (name: string) => events.filter((e) => e.event === name);
  return { events, named, closedMs: Date.now() - started, raw: JSON.stringify(events) };
}

describe('remembered on the stream, after done', () => {
  /** One beat answered with `first`; the next beat streamed while that choice settles. */
  async function streamSecondBeat(s: Story, first: typeof moves) {
    as(s === story.admin ? ADMIN : s === story.partner ? PARTNER : PLAYER);
    movesFor = s;
    const session = await sessions.startSession(s.userId, s.storylineId);
    const one = await playBeat(session.id);
    moves = first;
    await answer(session.id, one.turn);
    const two = await streamBeat(session.id);
    await drainAfterWork();
    moves = {};
    return { session, one, two };
  }

  it('tells the choice the beat led on from as soon as it settles, then closes', async () => {
    const { session, one, two } = await streamSecondBeat(story.admin, {
      maya: { closeness: 6, memory: 'you told her the truth' },
    });
    const done = two.named('done');
    expect(done).toHaveLength(1);
    // The beat's own note: nothing had settled when it was written.
    expect((done[0].data.turn as { remembered: unknown }).remembered).toEqual([]);
    const late = two.named('remembered');
    expect(late).toHaveLength(1);
    expect(late[0].data).toEqual({
      remembered: [
        {
          person: { id: story.admin.maya.personId, name: 'Maya', isSelf: false },
          memory: 'you told her the truth',
          turnId: one.turn.id,
          moved: 'closer',
        },
      ],
    });
    // After done, never before it; and it's the last thing sent.
    expect(two.events.at(-1)!.event).toBe('remembered');

    // Told once: the next beat doesn't tell it again, streamed or not.
    const two2 = (done[0].data.turn as { id: string; choices: { id: string }[] }) ?? null;
    await answer(session.id, two2);
    const three = await playBeat(session.id);
    expect(three.turn.remembered).toEqual([]);
    const [told] = await db.select().from(storyTurns).where(eq(storyTurns.id, one.turn.id));
    expect(told.rememberedToldAt).not.toBeNull();
  });

  it('sends nothing more when nothing is worth telling, and closes at once', async () => {
    const { two } = await streamSecondBeat(story.admin, { maya: { closeness: 2 } });
    expect(two.named('remembered')).toHaveLength(0);
    expect(two.events.at(-1)!.event).toBe('done');
  });

  it('sends nothing more for a player the switches don’t cover', async () => {
    env.LIFE_STATE = 'on';
    const { two } = await streamSecondBeat(story.player, { maya: { closeness: 9 } });
    expect(two.named('remembered')).toHaveLength(0);
    expect(two.named('done')[0].data.turn).not.toHaveProperty('remembered');
  });

  it('never repeats the beat’s own note: one per beat', async () => {
    // The first choice settles before the third beat is written, so the
    // third beat carries it; the second choice, settling on the third beat's
    // stream, waits for the beat after.
    as(ADMIN);
    movesFor = story.admin;
    const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const one = await playBeat(session.id);
    moves = { maya: { closeness: 7, memory: 'you came back' } };
    await answer(session.id, one.turn);
    const two = await playBeat(session.id);
    await drainAfterWork();
    moves = { jordan: { closeness: 8, memory: 'you remembered his birthday' } };
    await answer(session.id, two.turn);
    const three = await streamBeat(session.id);
    await drainAfterWork();
    const done = three.named('done')[0].data.turn as { remembered: Array<{ turnId: string }> };
    // Not on beat two's stream (it was plain), so with beat three.
    expect(done.remembered.map((r) => r.turnId)).toEqual([one.turn.id]);
    expect(three.named('remembered')).toHaveLength(0);
  });

  it('gives up quietly when the settle doesn’t finish in time, and holds nothing meanwhile', async () => {
    const before = { ...lateRememberedTiming };
    lateRememberedTiming.waitMs = 600;
    try {
      as(ADMIN);
      movesFor = story.admin;
      const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
      const one = await playBeat(session.id);
      moves = { maya: { closeness: 9, memory: 'you told her' } };
      await answer(session.id, one.turn);
      // Someone else holds the choice's lease and never finishes: in flight.
      await sessionWriter.startConsequenceAttempt(db, one.turn.id);

      const started = Date.now();
      const streaming = streamBeat(session.id);
      // While it waits, the next answer and the next beat go through.
      await vi.waitFor(async () => {
        const [row] = await db
          .select({ id: storyTurns.id })
          .from(storyTurns)
          .where(eq(storyTurns.sessionId, session.id));
        expect(row).toBeDefined();
      });
      const two = await streaming;
      expect(two.named('remembered')).toHaveLength(0);
      expect(two.named('done')).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(5000);
      // done went out before the wait, the stream closed after it.
      expect(two.named('done')[0].atMs).toBeLessThan(two.closedMs);
      expect(two.closedMs - two.named('done')[0].atMs).toBeGreaterThanOrEqual(400);

      const turn = two.named('done')[0].data.turn as { id: string; choices: { id: string }[] };
      await answer(session.id, turn);
      const three = await playBeat(session.id);
      expect(three.turn.id).not.toBe(turn.id);
    } finally {
      Object.assign(lateRememberedTiming, before);
    }
  });

  it('answers the next beat while a stream is still waiting', async () => {
    const before = { ...lateRememberedTiming };
    lateRememberedTiming.waitMs = 1500;
    try {
      as(ADMIN);
      movesFor = story.admin;
      const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
      const one = await playBeat(session.id);
      await answer(session.id, one.turn);
      await sessionWriter.startConsequenceAttempt(db, one.turn.id);

      // Read until done, then act while the stream is still open.
      const response = await turnRoute.POST(
        new Request(`http://api.test/api/v1/sessions/${session.id}/turn`, {
          method: 'POST',
          headers: { accept: 'text/event-stream' },
        }),
        ctx({ sessionId: session.id })
      );
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes('event: done')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      const doneData = JSON.parse(/event: done\ndata: (.*)\n/.exec(text)![1]);
      const started = Date.now();
      await answerRoute.POST(
        post(`/api/v1/sessions/${session.id}/answer`, {
          turnId: doneData.turn.id,
          choiceId: doneData.turn.choices[0].id,
        }),
        ctx({ sessionId: session.id })
      );
      const next = await playBeat(session.id);
      expect(next.turn.id).not.toBe(doneData.turn.id);
      // Neither waited for the open stream.
      expect(Date.now() - started).toBeLessThan(1000);
      while (!(await reader.read()).done) {
        // drain
      }
    } finally {
      Object.assign(lateRememberedTiming, before);
    }
  });

  it('never holds an ending’s stream open', async () => {
    as(ADMIN);
    movesFor = story.admin;
    const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const one = await playBeat(session.id);
    moves = { maya: { closeness: 9, memory: 'you stayed' } };
    await answer(session.id, one.turn);
    await db
      .update(storylinesTable)
      .set({ targetBeats: 2 })
      .where(eq(storylinesTable.id, story.admin.storylineId));
    const two = await streamBeat(session.id);
    const turn = two.named('done')[0].data.turn as { isEnding: boolean };
    expect(turn.isEnding).toBe(true);
    expect(two.named('remembered')).toHaveLength(0);
  });

  it('leaves the plain JSON path as it was: the note comes with the next beat', async () => {
    as(ADMIN);
    movesFor = story.admin;
    const session = await sessions.startSession(story.admin.userId, story.admin.storylineId);
    const one = await playBeat(session.id);
    moves = { maya: { closeness: 6 } };
    await answer(session.id, one.turn);
    const two = await playBeat(session.id);
    expect(two.raw).not.toContain('event:');
    await drainAfterWork();
    moves = {};
    await answer(session.id, two.turn);
    const three = await playBeat(session.id);
    expect(three.turn.remembered).toHaveLength(1);
    expect(three.turn.remembered[0].turnId).toBe(one.turn.id);
  });
});
