import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

/**
 * "Your life" (unit 7 of the life build) against a real database and the fake
 * generator: the consequence step moving the player's own scales, the beat
 * writer's line, the ending's timeline line, `GET /api/v1/me/life`, the
 * backfill, and the guest merge. Only the session is stubbed.
 */
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));

const { db } = await import('@/index');
const { env } = await import('@/env');
const {
  duets,
  lifeStoryLines,
  playerLife,
  playerLifeChanges,
  storylines: storylinesTable,
  storylineSessions,
  storyTurns,
  users,
} = await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures, NOTHING_ABOUT_THE_READER } = await import('@/lib/ai/fixtures');
const { lifeYouConsequencePrompt, lifeDuetYouConsequencePrompt } =
  await import('@/lib/ai/prompts/consequence.prompt');
const { endingLifePrompt } = await import('@/lib/ai/prompts/ending.prompt');
const { lifeBackfillPrompt } = await import('@/lib/ai/prompts/life-backfill.prompt');
const { DRIFT_HALF_LIFE_MS, MAX_STAT_STEP, STAT_MIDDLE } = await import('@/lib/life/your-life');
const persons = await import('../persons/persons.service');
const storylines = await import('../storylines/storylines.service');
const sessions = await import('../sessions/sessions.service');
const timeline = await import('../timeline/timeline.service');
const { advanceSession, commitChoice, generateConsequences, generateTurn } =
  await import('../generation/turns.service');
const { writeEnding } = await import('../endings/ending.service');
const { createGuest } = await import('../guests/guests.service');
const { claimGuest } = await import('../guests/guests.claim');
const { lifeScreenCovers, lifeStatsFor } = await import('./your-life.service');
const { backfillLife, backfillPlayer } = await import('./your-life.backfill');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const route = await import('@/app/api/v1/me/life/route');

type FakeGenerator = ReturnType<typeof createFakeGenerator>;

const ADMIN = 'user_your_life_admin';
const OTHER_ADMIN = 'user_your_life_admin_b';
const PLAYER = 'user_your_life_player';

type Account = {
  userId: string;
  storylineId: string;
  mayaCharacterId: string;
};
let admin: Account;
let otherAdmin: Account;
let player: Account;
let fake: FakeGenerator;

async function makeAccount(clerkId: string, role: 'admin' | 'player'): Promise<Account> {
  await db.delete(users).where(eq(users.clerkId, clerkId));
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@your-life.local`, role })
    .returning({ id: users.id });
  const userId = user.id;
  const storylineId = await story(userId, 'The spare key');
  return { userId, storylineId, mayaCharacterId: castOf.get(storylineId)! };
}

/** Maya's character id, by storyline. */
const castOf = new Map<string, string>();

/**
 * A ready storyline: the player, Maya (met in the first beat) and Jules (in the
 * cast, never in a beat, so never met). Ends at its second beat.
 */
async function story(userId: string, title: string): Promise<string> {
  const storyline = await storylines.createStoryline(userId, {
    title,
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  await db
    .update(storylinesTable)
    .set({ targetBeats: 6 })
    .where(eq(storylinesTable.id, storyline.id));
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const jules = await persons.createPerson(userId, { name: 'Jules' });
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  await storylines.castCharacter(userId, storyline.id, jules.id);
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
  castOf.set(storyline.id, b.id);
  return storyline.id;
}

/** A beat played and answered, ready for its consequences. */
async function answeredTurn(account: { userId: string; storylineId: string }) {
  const session = await sessions.startSession(account.userId, account.storylineId);
  const turn = await generateTurn(account.userId, session.id, { generator: fake });
  await commitChoice(account.userId, turn.id, turn.choices[0].id);
  return { session, turn };
}

/** The "your life" consequence prompt answers with these steps, and one beat. */
function youAnswers(moodStep: number | null, socialStep: number | null) {
  const value = {
    events: [
      {
        title: 'She heard it',
        description: 'Maya read it and did not answer.',
        stakes: null,
        participantCharacterIds: [],
        actorCharacterId: null,
      },
    ],
    contextEntries: [],
    relationshipStates: [],
    standing: [],
    moodStep,
    socialStep,
    aboutReader: NOTHING_ABOUT_THE_READER,
  };
  fake.register(lifeYouConsequencePrompt, () => value);
  fake.register(lifeDuetYouConsequencePrompt, () => ({
    ...value,
    events: value.events.map((e) => ({ ...e, partnerKnows: false })),
  }));
}

/** A story played to its ending (beat 2), its ending page not yet written. */
async function endedSession(account: { userId: string; storylineId: string }) {
  const session = await sessions.startSession(account.userId, account.storylineId);
  const first = await advanceSession(account.userId, session.id, { generator: fake });
  await commitChoice(account.userId, first.id, first.choices[0].id);
  const last = await advanceSession(account.userId, session.id, { generator: fake });
  expect(last.isEnding).toBe(true);
  return session;
}

const statsOf = async (userId: string) =>
  (await db.select().from(playerLife).where(eq(playerLife.userId, userId)))[0];

const linesOf = (userId: string) =>
  db.select().from(lifeStoryLines).where(eq(lifeStoryLines.userId, userId));

function signIn(userId: string, role: 'admin' | 'player' = 'admin', isGuest = false) {
  auth.requireCurrentUser.mockResolvedValue({ id: userId, role, isGuest } as never);
}

async function getLife() {
  const response = await route.GET(new Request('http://test/api/v1/me/life'), {} as never);
  expect(response.status).toBe(200);
  return (await response.json()).life;
}

beforeAll(async () => {
  admin = await makeAccount(ADMIN, 'admin');
  otherAdmin = await makeAccount(OTHER_ADMIN, 'admin');
  player = await makeAccount(PLAYER, 'player');
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.clerkId, [ADMIN, OTHER_ADMIN, PLAYER]));
});

beforeEach(async () => {
  env.LIFE_SCREEN = 'admins';
  env.LIFE_STATE = 'admins';
  fake = createFakeGenerator();
  registerFixtures(fake);
  for (const account of [admin, otherAdmin, player]) {
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, account.userId));
    await db.delete(playerLife).where(eq(playerLife.userId, account.userId));
    await db.delete(playerLifeChanges).where(eq(playerLifeChanges.userId, account.userId));
  }
});

afterAll(() => {
  env.LIFE_SCREEN = 'off';
});

describe('who has "your life"', () => {
  it('is LIFE_SCREEN, only where LIFE_STATE covers the player too', () => {
    expect(lifeScreenCovers(true, 'admins', 'admins')).toBe(true);
    expect(lifeScreenCovers(false, 'admins', 'on')).toBe(false);
    expect(lifeScreenCovers(false, 'on', 'on')).toBe(true);
    expect(lifeScreenCovers(false, 'on', 'admins')).toBe(false);
    expect(lifeScreenCovers(true, 'off', 'on')).toBe(false);
    expect(lifeScreenCovers(true, 'on', 'off')).toBe(false);
  });
});

describe('the consequence step', () => {
  it('shows the reader in words, starting at the middle, and records the clamped steps', async () => {
    youAnswers(-9, 2);
    const { turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    const call = fake.foregroundCalls.at(-1)!;
    expect(call.promptName).toBe('consequence.life.you');
    expect(call.prompt).toContain('## How the reader is lately\nmood okay, socially in the mix');

    expect(await statsOf(admin.userId)).toMatchObject({
      mood: STAT_MIDDLE - MAX_STAT_STEP,
      social: STAT_MIDDLE + 2,
      source: 'consequence',
    });
    const changes = await db
      .select()
      .from(playerLifeChanges)
      .where(eq(playerLifeChanges.userId, admin.userId));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      storylineId: admin.storylineId,
      turnId: turn.id,
      moodDelta: -MAX_STAT_STEP,
      socialDelta: 2,
      moodAfter: 45,
      socialAfter: 52,
    });
  });

  it('records nothing, and makes no row, when the choice moved neither', async () => {
    youAnswers(null, 0);
    const { turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    expect(await statsOf(admin.userId)).toBeUndefined();
  });

  it('applies a step to the scale as drifted since it was last set', async () => {
    await db.insert(playerLife).values({
      userId: admin.userId,
      mood: 90,
      social: 50,
      settledAt: new Date(Date.now() - DRIFT_HALF_LIFE_MS),
      source: 'consequence',
    });
    youAnswers(-2, null);
    const { turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    // 90 drifts halfway back to 70, then -2.
    expect((await statsOf(admin.userId)).mood).toBe(68);
  });

  it('runs only once per decision: a retry records nothing more', async () => {
    youAnswers(3, 3);
    const { turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    expect((await statsOf(admin.userId)).mood).toBe(53);
  });

  it('gives a player LIFE_SCREEN does not cover the life prompt without it', async () => {
    env.LIFE_STATE = 'on';
    const { turn } = await answeredTurn(player);
    await generateConsequences(player.userId, turn.id, { generator: fake });
    const call = fake.foregroundCalls.at(-1)!;
    expect(call.promptName).toBe('consequence.life');
    expect(call.prompt).not.toContain('How the reader is lately');
    expect(await statsOf(player.userId)).toBeUndefined();
  });

  it('is off for everyone with LIFE_SCREEN off', async () => {
    env.LIFE_SCREEN = 'off';
    const { turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('consequence.life');
    expect(await statsOf(admin.userId)).toBeUndefined();
  });

  it("moves only the player's own scales in a story for two", async () => {
    await db.insert(duets).values({
      premise: 'your-life-test',
      sideAUserId: admin.userId,
      sideBUserId: otherAdmin.userId,
      sideAStorylineId: admin.storylineId,
      sideAPartnerCharacterId: admin.mayaCharacterId,
      sideAPartnerIndex: 0,
      sideBPartnerIndex: 0,
      sideAName: 'Blossom',
      sideBName: 'Maya',
    });
    try {
      youAnswers(4, -4);
      const { turn } = await answeredTurn(admin);
      await generateConsequences(admin.userId, turn.id, { generator: fake });
      expect(fake.foregroundCalls.at(-1)!.promptName).toBe('consequence.duet.life.you');
      expect(await statsOf(admin.userId)).toMatchObject({ mood: 54, social: 46 });
      expect(await statsOf(otherAdmin.userId)).toBeUndefined();
    } finally {
      await db.delete(duets).where(eq(duets.premise, 'your-life-test'));
    }
  });
});

describe('the beat writer', () => {
  it('is shown one line of words once something is recorded', async () => {
    await db.insert(playerLife).values({
      userId: admin.userId,
      mood: 23,
      social: 37,
      source: 'consequence',
    });
    const session = await sessions.startSession(admin.userId, admin.storylineId);
    await generateTurn(admin.userId, session.id, { generator: fake });
    const call = fake.foregroundCalls.find((c) => c.promptName === 'turn.generate')!;
    expect(call.prompt).toContain(
      '## How the reader is lately\nmood kind of meh, socially a bit on the outside'
    );
    expect(call.prompt).toContain('let someone check in on them');
    expect(call.prompt).not.toMatch(/\b(23|37)\b/);
  });

  it('gets the usual prompt with nothing recorded, or with LIFE_SCREEN off', async () => {
    const first = await sessions.startSession(admin.userId, admin.storylineId);
    await generateTurn(admin.userId, first.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.prompt).not.toContain('How the reader is lately');

    await db
      .insert(playerLife)
      .values({ userId: admin.userId, mood: 20, social: 20, source: 'consequence' });
    env.LIFE_SCREEN = 'off';
    const second = await sessions.startSession(admin.userId, admin.storylineId);
    await generateTurn(admin.userId, second.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.prompt).not.toContain('How the reader is lately');
  });
});

describe('the ending step', () => {
  it('asks for the line in the same call and keeps it with the story', async () => {
    const session = await endedSession(admin);
    await writeEnding(admin.userId, session.id, { generator: fake });

    expect(fake.foregroundCalls.filter((c) => c.promptName.startsWith('ending.'))).toHaveLength(1);
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('ending.summarise.life');
    const [line] = await linesOf(admin.userId);
    expect(line).toMatchObject({
      sessionId: session.id,
      line: 'you stayed up with Maya',
      source: 'ending',
    });
  });

  it('drops a line naming someone the player never met, and keeps the ending', async () => {
    fake.register(endingLifePrompt, ({ vars }) => ({
      title: 'the long way home',
      summary: 'you said it. it cost you.',
      keyChoices: vars.session.turns.flatMap((t, i) =>
        t.selectedChoiceLabel ? [{ beat: i + 1, label: 'you said it' }] : []
      ),
      storyNights: 1,
      line: 'you ran into Jules',
    }));
    const session = await endedSession(admin);
    const ending = await writeEnding(admin.userId, session.id, { generator: fake });
    expect(ending?.title).toBe('the long way home');
    // Tried, with no line kept: the backfill won't ask about it again.
    expect((await linesOf(admin.userId)).map((l) => l.line)).toEqual([null]);
  });

  it('is the usual ending for a player it does not cover', async () => {
    const session = await endedSession(player);
    await writeEnding(player.userId, session.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('ending.summarise');
    expect(await linesOf(player.userId)).toEqual([]);
  });
});

describe('GET /api/v1/me/life', () => {
  it('shows the stats as cells and words, this story, and the timeline', async () => {
    const ended = await endedSession(admin);
    await writeEnding(admin.userId, ended.id, { generator: fake });
    // Whatever the first story's decisions moved, start this one at the middle.
    await db.delete(playerLife).where(eq(playerLife.userId, admin.userId));
    youAnswers(-4, 3);
    const { session, turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    signIn(admin.userId);
    const life = await getLife();
    expect(life.stats).toEqual({
      mood: { cells: 5, word: 'okay', moved: 'down' },
      social: { cells: 5, word: 'in the mix', moved: 'up' },
    });
    expect(life.current).toEqual({
      sessionId: session.id,
      storylineId: admin.storylineId,
      title: 'The spare key',
      episode: null,
      episodes: null,
    });
    expect(life.timeline).toEqual([
      {
        sessionId: ended.id,
        storylineId: admin.storylineId,
        title: 'The spare key',
        line: 'you stayed up with Maya',
        endedAt: expect.any(String),
      },
    ]);
    // Never the numbers behind the cells.
    expect(JSON.stringify(life)).not.toMatch(/"(mood|social)":\s*\d/);
  });

  it('says which episode the current story is in, when it is told in episodes', async () => {
    youAnswers(null, null);
    const { session, turn } = await answeredTurn(admin);
    await db
      .update(storylineSessions)
      .set({ episodic: true })
      .where(eq(storylineSessions.id, session.id));
    await db.update(storyTurns).set({ episode: 2 }).where(eq(storyTurns.id, turn.id));

    signIn(admin.userId);
    expect((await getLife()).current).toEqual({
      sessionId: session.id,
      storylineId: admin.storylineId,
      title: 'The spare key',
      episode: 2,
      episodes: 4,
    });
  });

  it('drifts toward the middle on read, and has no current story between stories', async () => {
    youAnswers(null, null);
    await db.insert(playerLife).values({
      userId: admin.userId,
      mood: 90,
      social: 10,
      settledAt: new Date(Date.now() - DRIFT_HALF_LIFE_MS),
      source: 'backfill',
    });
    const ended = await endedSession(admin);
    signIn(admin.userId);
    const life = await getLife();
    expect(life.stats.mood).toEqual({ cells: 7, word: 'good', moved: null });
    expect(life.stats.social).toEqual({ cells: 3, word: 'a bit on the outside', moved: null });
    expect(life.current).toBeNull();
    expect(life.timeline.map((s: { sessionId: string }) => s.sessionId)).toEqual([ended.id]);
    expect(life.timeline[0].line).toBeNull();
  });

  it('starts a new playthrough of the same story without the last one’s arrows', async () => {
    youAnswers(3, -2);
    const { turn } = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    signIn(admin.userId);
    expect((await getLife()).stats.mood.moved).toBe('up');

    await sessions.startSession(admin.userId, admin.storylineId);
    const life = await getLife();
    expect(life.stats.mood.moved).toBeNull();
    expect(life.stats.social.moved).toBeNull();
  });

  it('starts a covered player with nothing recorded at the middle', async () => {
    signIn(admin.userId);
    const life = await getLife();
    expect(life.stats.mood).toEqual({ cells: 5, word: 'okay', moved: null });
    expect(life).toMatchObject({ current: null, timeline: [] });
  });

  it('is null for a player it does not cover, and for everyone with the switch off', async () => {
    signIn(player.userId, 'player');
    expect(await getLife()).toBeNull();
    env.LIFE_SCREEN = 'off';
    signIn(admin.userId);
    expect(await getLife()).toBeNull();
    env.LIFE_SCREEN = 'on';
    env.LIFE_STATE = 'admins';
    signIn(player.userId, 'player');
    expect(await getLife()).toBeNull();
  });

  it('is null for a guest, even one it covers, though their scales are kept', async () => {
    env.LIFE_SCREEN = 'on';
    env.LIFE_STATE = 'on';
    const guest = await createGuest(null);
    try {
      await db.insert(playerLife).values({
        userId: guest.user.id,
        mood: 85,
        social: 50,
        source: 'consequence',
      });
      signIn(guest.user.id, 'player', true);
      expect(await getLife()).toBeNull();
      expect(await statsOf(guest.user.id)).toMatchObject({ mood: 85 });
    } finally {
      await db.delete(users).where(eq(users.id, guest.user.id));
    }
  });

  it("shows only the player's own, in a story for two too", async () => {
    await db.insert(playerLife).values([
      { userId: admin.userId, mood: 15, social: 15, source: 'consequence' },
      { userId: otherAdmin.userId, mood: 95, social: 95, source: 'consequence' },
    ]);
    signIn(otherAdmin.userId);
    const life = await getLife();
    expect(life.stats.mood.word).toBe('really good');
    expect(life.stats.social.word).toBe('well liked');
  });

  it('leaves a deleted story out, and its line goes with it', async () => {
    const otherStoryline = await story(admin.userId, 'The wedding');
    const ended = await endedSession({ userId: admin.userId, storylineId: otherStoryline });
    await writeEnding(admin.userId, ended.id, { generator: fake });
    expect(await linesOf(admin.userId)).toHaveLength(1);

    await db.delete(storylinesTable).where(eq(storylinesTable.id, otherStoryline));
    expect(await linesOf(admin.userId)).toEqual([]);
    signIn(admin.userId);
    expect((await getLife()).timeline).toEqual([]);
  });
});

describe("the storyteller's hook", () => {
  it('reads the drifted scales and favours reconnect stories when social standing is low', async () => {
    await db
      .insert(playerLife)
      .values({ userId: admin.userId, mood: 50, social: 25, source: 'consequence' });
    expect(await lifeStatsFor(admin.userId)).toMatchObject({
      social: 25,
      socialWord: 'a bit on the outside',
      favoursReconnect: true,
    });
    expect(await lifeStatsFor(player.userId)).toBeNull();
    env.LIFE_SCREEN = 'off';
    expect(await lifeStatsFor(admin.userId)).toBeNull();
  });
});

describe('the backfill', () => {
  /** An ended story with its ending page written, but no line. */
  async function finishedWithoutLine(account: { userId: string; storylineId: string }) {
    env.LIFE_SCREEN = 'off';
    const session = await endedSession(account);
    await writeEnding(account.userId, session.id, { generator: fake });
    env.LIFE_SCREEN = 'admins';
    return session;
  }

  const backfillCalls = () =>
    fake.foregroundCalls.filter((c) => c.promptName === 'life.backfill').length;

  it('says who is owed on a dry run, and makes no call', async () => {
    await finishedWithoutLine(admin);
    await finishedWithoutLine(player);
    const result = await backfillLife({ generator: fake, dryRun: true });
    expect(result).toMatchObject({ owed: 1, queued: 1, written: 0 });
    expect(backfillCalls()).toBe(0);
  });

  it('sets the starting stats and the lines in one call, then has nothing left to do', async () => {
    const ended = await finishedWithoutLine(admin);
    const first = await backfillLife({ generator: fake });
    expect(first).toMatchObject({ owed: 1, written: 1, lines: 1, stats: 1, failed: 0 });
    expect(backfillCalls()).toBe(1);
    expect(await statsOf(admin.userId)).toMatchObject({ mood: 30, social: 50, source: 'backfill' });
    const [line] = await linesOf(admin.userId);
    expect(line).toMatchObject({ sessionId: ended.id, source: 'backfill' });
    expect(line.line).toBe('you saw the spare key through');

    // Idempotent: a second run is owed nothing and makes no call.
    const second = await backfillLife({ generator: fake });
    expect(second).toMatchObject({ owed: 0, written: 0 });
    expect(backfillCalls()).toBe(1);
    expect(await linesOf(admin.userId)).toHaveLength(1);
  });

  it('never overwrites stats the consequence step has set, but still writes the lines', async () => {
    await finishedWithoutLine(admin);
    await db
      .insert(playerLife)
      .values({ userId: admin.userId, mood: 77, social: 12, source: 'consequence' });
    const done = await backfillPlayer(admin.userId, { generator: fake });
    expect(done).toEqual({ outcome: 'written', lines: 1, stats: false });
    expect(await statsOf(admin.userId)).toMatchObject({
      mood: 77,
      social: 12,
      source: 'consequence',
    });
  });

  it("treats a dealt life's row as stats never settled: nothing to read, and the backfill still sets them", async () => {
    await finishedWithoutLine(admin);
    // What starting a dealt life leaves for a player with no stats: the four
    // bars, and placeholders where mood and social have to be.
    await db.insert(playerLife).values({
      userId: admin.userId,
      mood: 50,
      social: 50,
      source: 'deal',
      happiness: 61,
      health: 40,
      money: 12,
      reputation: 73,
    });
    const service = await import('./your-life.service');
    expect(await service.statsNow(admin.userId)).toBeNull();

    const done = await backfillPlayer(admin.userId, { generator: fake });
    expect(done).toEqual({ outcome: 'written', lines: 1, stats: true });
    expect(await statsOf(admin.userId)).toMatchObject({
      mood: 30,
      social: 50,
      source: 'backfill',
      happiness: 61,
      health: 40,
      money: 12,
      reputation: 73,
    });
    expect(await service.statsNow(admin.userId)).toMatchObject({ mood: 30 });
    // And once: a second run is owed nothing.
    expect(await backfillPlayer(admin.userId, { generator: fake })).toMatchObject({
      outcome: 'skipped',
    });
  });

  it('leaves nothing behind when the call fails', async () => {
    await finishedWithoutLine(admin);
    fake.register(lifeBackfillPrompt, () => {
      throw new Error('provider down');
    });
    const result = await backfillLife({ generator: fake });
    expect(result).toMatchObject({ owed: 1, failed: 1, written: 0 });
    expect(await statsOf(admin.userId)).toBeUndefined();
    expect(await linesOf(admin.userId)).toEqual([]);
  });

  it('leaves nothing behind when the write fails part way', async () => {
    await finishedWithoutLine(admin);
    // Both inserts land, then the transaction fails before it commits: neither
    // the lines nor the stats may survive it.
    fake.register(lifeBackfillPrompt, ({ vars }) => ({
      mood: 'low',
      social: 'out of it',
      lines: vars.stories.map((s) => ({ story: s.key, line: 'you went home' })),
    }));
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce(async (work) =>
      (db.transaction as unknown as typeof db.transaction).call(db, async (tx) => {
        await work(tx);
        throw new Error('commit failed');
      })
    );
    try {
      await expect(backfillPlayer(admin.userId, { generator: fake })).rejects.toThrow(
        'commit failed'
      );
    } finally {
      spy.mockRestore();
    }
    expect(await statsOf(admin.userId)).toBeUndefined();
    expect(await linesOf(admin.userId)).toEqual([]);
  });

  it('drops a line naming someone the player never met', async () => {
    await finishedWithoutLine(admin);
    fake.register(lifeBackfillPrompt, ({ vars }) => ({
      mood: 'okay',
      social: 'liked',
      lines: vars.stories.map((s) => ({ story: s.key, line: 'you met Jules' })),
    }));
    const done = await backfillPlayer(admin.userId, { generator: fake });
    expect(done.lines).toBe(0);
    expect(await statsOf(admin.userId)).toMatchObject({ social: 70 });
    // The story is marked as tried, so a second run is owed nothing and makes no call.
    expect((await linesOf(admin.userId)).map((l) => l.line)).toEqual([null]);
    expect(await backfillLife({ generator: fake })).toMatchObject({ owed: 0 });
    expect(backfillCalls()).toBe(1);
  });

  it('does nothing with either switch off', async () => {
    await finishedWithoutLine(admin);
    env.LIFE_SCREEN = 'off';
    expect(await backfillLife({ generator: fake })).toMatchObject({ owed: 0 });
    env.LIFE_SCREEN = 'admins';
    env.LIFE_STATE = 'off';
    expect(await backfillLife({ generator: fake })).toMatchObject({ owed: 0 });
    expect(backfillCalls()).toBe(0);
  });
});

describe("a guest's life", () => {
  it('moves into an account without one, and gives way to an account that has one', async () => {
    const make = async (clerkId: string) => {
      await db.delete(users).where(eq(users.clerkId, clerkId));
      const [row] = await db
        .insert(users)
        .values({ clerkId, email: `${clerkId}@your-life.local` })
        .returning({ id: users.id });
      return row.id;
    };
    const claim = async (clerkId: string) => {
      const guest = await createGuest(null);
      await db
        .insert(playerLife)
        .values({ userId: guest.user.id, mood: 20, social: 20, source: 'consequence' });
      await claimGuest({
        guestId: guest.user.id,
        clerkId,
        fetchIdentity: async () => ({ email: `${clerkId}@your-life.local` }) as never,
      });
    };

    const fresh = 'user_your_life_guest_fresh';
    const lived = 'user_your_life_guest_lived';
    const freshId = await make(fresh);
    const livedId = await make(lived);
    try {
      await claim(fresh);
      expect(await statsOf(freshId)).toMatchObject({ mood: 20 });

      await db
        .insert(playerLife)
        .values({ userId: livedId, mood: 80, social: 80, source: 'backfill' });
      await claim(lived);
      const rows = await db
        .select()
        .from(playerLife)
        .where(and(eq(playerLife.userId, livedId)));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ mood: 80 });
    } finally {
      await db.delete(users).where(inArray(users.clerkId, [fresh, lived]));
    }
  });
});
