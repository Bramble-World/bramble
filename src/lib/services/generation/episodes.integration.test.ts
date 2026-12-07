import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, like, sql } from 'drizzle-orm';

/**
 * Episodes (story-phase.ts) against a real database and the fake model: a pool
 * story started while `EPISODES` covers the player is told in four episodes,
 * each ending on a hook with a break before the next, the last ending the
 * story; flipping the switch never changes a story already going; a break and
 * a pause never fall on one beat; and the break survives a refused beat.
 *
 * The fake ends each episode, and the story, as soon as its window allows, so
 * a whole story is 16 beats: four episodes of four.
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
      // The blocking pause, which a break must never fall on; the story going
      // on around the wait is pauses.integration.test.ts's.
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

const { env } = await import('@/env');
const { db } = await import('@/index');
const { persons, storylines, storylineSessions, storyTemplates, storyTurns, users } =
  await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { RateLimitError, ReplyPendingError } = await import('@/lib/utils/errors');
const { currentPlaythroughView } = await import('@/lib/api/views');
const { sessionResponse: respond } = await import('@/lib/api/session-response');
const { getUserById } = await import('../users/users.reader');
const sessions = await import('../sessions/sessions.service');
const sessionReader = await import('../sessions/sessions.reader');
const { instantiateTemplate, startNextStory: startNext } = await import('../pool/next.service');
const { clientShowsEpisodes, CLIENT_HEADER } = await import('@/lib/api/client-version');
/** Started from an app that shows episode breaks, unless said otherwise. */
const startNextStory = (
  userId: string,
  sessionId: string,
  opts: { how: 'countdown' | 'begin_now' | 'later'; clientShowsEpisodes?: boolean }
) => startNext(userId, sessionId, { clientShowsEpisodes: true, ...opts });
const { advanceSession, commitChoice } = await import('./turns.service');
type BeatDraftType = import('./beat-draft').BeatDraft;
const { TURN_ENERGY_PER_DAY } = await import('../sessions/energy.service');

const CLERK = 'user_episodes_';
const SEED_SLUG = 'episodes-test-seed';

let fake: ReturnType<typeof createFakeGenerator>;
let seedId: string;

async function newUser(name: string, role: 'player' | 'admin' = 'player') {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@episodes.local`, role })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'You', isSelf: true });
  return user.id;
}

/** A pool story, already started, told in episodes or not. */
async function poolSession(userId: string, episodic: boolean) {
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, seedId, SEED_STORIES['close-friends'])
  );
  await db.update(storylineSessions).set({ episodic }).where(eq(storylineSessions.id, sessionId));
  return sessionId;
}

/** A pool story played to its ending, with a short budget so it ends at beat 2. */
async function finishAStory(userId: string) {
  const sessionId = await poolSession(userId, false);
  const session = await sessions.getSession(userId, sessionId);
  await db.update(storylines).set({ targetBeats: 6 }).where(eq(storylines.id, session.storylineId));
  const first = await advanceSession(userId, sessionId, { generator: fake });
  await commitChoice(userId, first.id, first.choices[0].id);
  expect((await advanceSession(userId, sessionId, { generator: fake })).isEnding).toBe(true);
  return sessionId;
}

/** Writes and answers one beat. */
async function play(
  userId: string,
  sessionId: string,
  deps: Parameters<typeof advanceSession>[2] = {}
) {
  const turn = await advanceSession(userId, sessionId, { generator: fake, ...deps });
  if (!turn.isEnding) await commitChoice(userId, turn.id, turn.choices[0].id);
  return turn;
}

async function rows(sessionId: string) {
  return db
    .select({
      turnOrder: storyTurns.turnOrder,
      episode: storyTurns.episode,
      endsEpisode: storyTurns.endsEpisode,
      episodeHook: storyTurns.episodeHook,
      isEnding: storyTurns.isEnding,
      replyLater: storyTurns.replyLater,
    })
    .from(storyTurns)
    .where(eq(storyTurns.sessionId, sessionId))
    .orderBy(storyTurns.turnOrder);
}

/** The session as the routes return it, for this player. */
async function sessionResponse(userId: string, sessionId: string) {
  return respond((await getUserById(userId))!, sessionId);
}

const events = (name: string) => captured.filter((c) => c.event.name === name);

beforeAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(eq(storyTemplates.slug, SEED_SLUG));
  const [seed] = await db
    .insert(storyTemplates)
    .values({
      origin: 'seed',
      slug: SEED_SLUG,
      status: 'ready',
      content: SEED_STORIES['close-friends'],
    })
    .returning({ id: storyTemplates.id });
  seedId = seed.id;
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(eq(storyTemplates.slug, SEED_SLUG));
});

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  env.EPISODES = 'on';
  captured.length = 0;
  fake = createFakeGenerator();
  registerFixtures(fake);
});

describe('a story told in episodes', () => {
  it('ends an episode on a hook, then waits at a break until the next is asked for', async () => {
    const player = await newUser('break');
    const sessionId = await poolSession(player, true);

    for (let i = 0; i < 3; i += 1) {
      const turn = await play(player, sessionId);
      expect(turn.episode).toBe(1);
      expect(turn.endsEpisode).toBe(false);
      expect((await sessionResponse(player, sessionId)).episodeBreak).toBeNull();
    }
    const last = await play(player, sessionId);
    expect(last).toMatchObject({ episode: 1, endsEpisode: true, isEnding: false });
    // Lowercased for the app: the fixture writes it with a capital.
    expect(last.episodeHook).toBe('nobody has said who was in the car.');
    expect(last.choices.length).toBeGreaterThanOrEqual(2);

    const view = await sessionResponse(player, sessionId);
    expect(view.state).toBe('awaiting_turn');
    expect(view.episodeBreak).toEqual({
      number: 1,
      of: 4,
      hook: 'nobody has said who was in the car.',
    });
    expect(view.history.at(-1)?.turn.episode).toEqual({
      number: 1,
      of: 4,
      endsHere: true,
      hook: 'nobody has said who was in the car.',
    });

    // On the world screen too, so the desk knows on launch.
    const current = await sessionReader.currentPlaythrough(player);
    expect(currentPlaythroughView(current!).episodeBreak).toEqual(view.episodeBreak);

    // The next episode's first beat, asked for when the countdown ran out.
    const next = await advanceSession(player, sessionId, {
      generator: fake,
      episodeStart: 'countdown',
    });
    expect(next).toMatchObject({ episode: 2, endsEpisode: false });
    expect((await sessionResponse(player, sessionId)).episodeBreak).toBeNull();
    // The model was told where it picks up from.
    const told = fake.calls.findLast((c) => c.promptName.startsWith('turn.'))!;
    expect(told.promptName).toBe('turn.episode');
    expect(told.prompt).toContain('This beat opens episode 2, after a break.');
    expect(told.prompt).toContain('It ended on: nobody has said who was in the car.');
  });

  it('runs four episodes and ends the story in the fourth, about twenty beats in all', async () => {
    const player = await newUser('season');
    const sessionId = await poolSession(player, true);

    let turn;
    do {
      turn = await play(player, sessionId, { episodeStart: 'tap' });
    } while (!turn.isEnding);

    const written = await rows(sessionId);
    // The fake ends as soon as it may: four beats an episode.
    expect(written).toHaveLength(16);
    expect(written.map((t) => t.episode)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
    expect(written.filter((t) => t.endsEpisode).map((t) => t.turnOrder)).toEqual([4, 8, 12]);
    expect(written.at(-1)).toMatchObject({ isEnding: true, endsEpisode: false, episode: 4 });
    expect((await sessions.getSession(player, sessionId)).endedAt).not.toBeNull();

    expect(events('episode_ended').map((e) => e.event.properties)).toEqual([
      { episode: 1, of: 4, beats: 4, origin: 'seed' },
      { episode: 2, of: 4, beats: 4, origin: 'seed' },
      { episode: 3, of: 4, beats: 4, origin: 'seed' },
      { episode: 4, of: 4, beats: 4, origin: 'seed' },
    ]);
    expect(events('episode_started').map((e) => e.event.properties)).toEqual([
      { episode: 2, how: 'tap', origin: 'seed' },
      { episode: 3, how: 'tap', origin: 'seed' },
      { episode: 4, how: 'tap', origin: 'seed' },
    ]);
    expect(events('story_ended')).toHaveLength(1);
    expect(events('beat_played').map((e) => e.event.properties.episode)).toEqual(
      written.map((t) => t.episode)
    );
  });

  it('ends an episode on the last beat of its window, whatever the model says', async () => {
    const player = await newUser('window');
    const sessionId = await poolSession(player, true);
    // A model that never wants to end an episode.
    const { episodeTurnPrompt } = await import('@/lib/ai/prompts/turn.prompt');
    fake.register(episodeTurnPrompt, () => ({
      isEnding: false,
      endsEpisode: false,
      headline: 'Nothing has changed yet.',
      surfaceKind: 'none' as const,
      clockTime: null,
      dateLabel: null,
      notifications: [],
      narrative: 'You wait for someone to say it.',
      episodeHook: null,
      replyLater: 'none' as const,
      choices: [
        { label: 'Say it first', description: null, reply: null },
        { label: 'Wait', description: null, reply: null },
      ],
    }));

    for (let i = 0; i < 5; i += 1) expect((await play(player, sessionId)).endsEpisode).toBe(false);
    const sixth = await play(player, sessionId);
    expect(sixth).toMatchObject({ episode: 1, endsEpisode: true, episodeHook: null });
    expect((await sessionResponse(player, sessionId)).episodeBreak).toEqual({
      number: 1,
      of: 4,
      hook: null,
    });
  });

  it('streams its beats as any other', async () => {
    const player = await newUser('stream');
    const sessionId = await poolSession(player, true);
    const drafts: unknown[] = [];
    const turn = await advanceSession(player, sessionId, {
      generator: fake,
      onDraft: (draft) => drafts.push(draft),
    });
    expect(turn.episode).toBe(1);
    expect(drafts.length).toBeGreaterThan(0);
  });
});

/**
 * One writer built from parts: a story in episodes gets an email and a
 * boarding pass too, with its hook rules, when MORE_SURFACES covers the player
 * and the app can show them (`moreSurfaces`, from the build gate).
 */
describe('a story in episodes, with more surfaces', () => {
  const emailBeat = (endsEpisode: boolean) => ({
    isEnding: false,
    endsEpisode,
    headline: 'The housing office wrote back.',
    surfaceKind: 'email' as const,
    clockTime: null,
    dateLabel: null,
    notifications: [],
    emailFromCharacterId: null,
    emailFrom: 'housing office',
    emailTimeLabel: '9:12 am',
    emailSubject: 'your room',
    emailBody: 'we need your answer by friday.',
    tripFromCode: null,
    tripFromCity: null,
    tripToCode: null,
    tripToCity: null,
    tripDateLabel: null,
    tripBoardsLabel: null,
    tripGate: null,
    tripSeat: null,
    tripFlight: null,
    tripWhenLabel: null,
    narrative: 'You read it with your coat still on.',
    episodeHook: endsEpisode ? 'the room was never the real question.' : null,
    replyLater: 'none' as const,
    choices: [
      { label: 'Answer it', description: null, reply: null },
      { label: 'Leave it', description: null, reply: null },
    ],
  });

  beforeEach(async () => {
    env.MORE_SURFACES = 'on';
    const { episodeMoreSurfacesTurnPrompt } = await import('@/lib/ai/prompts/turn.prompt');
    // Ends the episode wherever the window allows, on an email.
    fake.register(episodeMoreSurfacesTurnPrompt, ({ vars }) =>
      emailBeat(vars.episode !== undefined && vars.episode.phase !== 'open')
    );
  });
  afterAll(() => {
    env.MORE_SURFACES = 'admins';
  });

  it('writes an email in an episode, and ends the episode on it with a hook', async () => {
    const player = await newUser('email-episode');
    const sessionId = await poolSession(player, true);

    const first = await play(player, sessionId, { moreSurfaces: true });
    expect(fake.calls.at(-1)!.promptName).toBe('turn.episode.more_surfaces');
    expect(fake.calls.at(-1)!.system).toContain('set surfaceKind to email');
    expect(fake.calls.at(-1)!.prompt).toContain('This is beat 1 of');
    expect(first).toMatchObject({ episode: 1, endsEpisode: false });
    expect(first.surfaces).toStrictEqual([
      {
        type: 'email',
        from: 'housing office',
        fromPerson: null,
        timeLabel: '9:12 am',
        subject: 'your room',
        body: 'we need your answer by friday.',
      },
    ]);

    let last = first;
    while (!last.endsEpisode) last = await play(player, sessionId, { moreSurfaces: true });
    expect(last).toMatchObject({
      episode: 1,
      endsEpisode: true,
      episodeHook: 'the room was never the real question.',
    });
    expect(last.surfaces.map((x) => x.type)).toStrictEqual(['email']);
    expect(events('beat_played').at(-1)!.event.properties).toMatchObject({
      surface: 'email',
      more_surfaces: true,
      episode: 1,
    });
  });

  it('streams the episodic email whole, never half of it', async () => {
    const player = await newUser('email-stream');
    const sessionId = await poolSession(player, true);
    const drafts: BeatDraftType[] = [];

    const turn = await advanceSession(player, sessionId, {
      generator: fake,
      moreSurfaces: true,
      onDraft: (draft) => drafts.push(draft),
    });

    expect(drafts.some((d) => d.kind === 'email')).toBe(true);
    for (const draft of drafts) {
      if (draft.surfaces.length) expect(draft.surfaces).toStrictEqual(turn.surfaces);
    }
    expect(drafts.some((d) => d.surfaces.length > 0)).toBe(true);
  });

  // The build gate and the switch hold in episodes as everywhere: without
  // them, an episodic story gets exactly the episodes writer.
  it.each([
    ['an app that cannot show them', 'on', false],
    ['the switch off', 'off', true],
  ] as const)('is the episodes writer alone with %s', async (_label, rollout, moreSurfaces) => {
    env.MORE_SURFACES = rollout;
    const player = await newUser(`gate-${rollout}`);
    const sessionId = await poolSession(player, true);

    await play(player, sessionId, { moreSurfaces });

    expect(fake.calls.at(-1)!.promptName).toBe('turn.episode');
    expect(fake.calls.at(-1)!.system).not.toContain('boarding_pass');
    expect(events('beat_played').at(-1)!.event.properties.more_surfaces).toBe(false);
  });
});

describe('who gets episodes', () => {
  it('decides when the next story starts, from EPISODES', async () => {
    const player = await newUser('switch');
    env.EPISODES = 'on';
    const started = await startNextStory(player, await finishAStory(player), { how: 'countdown' });
    expect((await sessions.getSession(player, started.sessionId)).episodic).toBe(true);
    expect(events('next_story_started').at(-1)?.event.properties).toMatchObject({ episodic: true });

    env.EPISODES = 'admins';
    const plain = await startNextStory(player, await finishAStory(player), { how: 'countdown' });
    expect((await sessions.getSession(player, plain.sessionId)).episodic).toBe(false);

    const admin = await newUser('switch-admin', 'admin');
    const theirs = await startNextStory(admin, await finishAStory(admin), { how: 'countdown' });
    expect((await sessions.getSession(admin, theirs.sessionId)).episodic).toBe(true);

    env.EPISODES = 'off';
    const off = await startNextStory(admin, await finishAStory(admin), { how: 'countdown' });
    expect((await sessions.getSession(admin, off.sessionId)).episodic).toBe(false);
  });

  // The build gate (MIN_IOS_BUILD_FOR_EPISODES): the request that starts the
  // story decides, as POST /sessions/{id}/next passes it on.
  it.each([
    ['ios/1.1 (48)', false],
    ['ios/1.2 (49)', true],
    ['ios/1.3 (60)', true],
    ['macos/1.0 (11)', false],
    [undefined, false],
  ] as const)('starts episodes for %s: %s', async (header, episodic) => {
    env.EPISODES = 'on';
    const player = await newUser(`build-${header ?? 'none'}`);
    const request = new Request(
      'https://api.test/x',
      header ? { headers: { [CLIENT_HEADER]: header } } : {}
    );
    const started = await startNextStory(player, await finishAStory(player), {
      how: 'countdown',
      clientShowsEpisodes: clientShowsEpisodes(request),
    });
    expect((await sessions.getSession(player, started.sessionId)).episodic).toBe(episodic);
    expect(events('next_story_started').at(-1)?.event.properties).toMatchObject({ episodic });
  });

  // No request at all (a sweep or a worker starting a story): never episodic.
  it('starts no episodes where there is no app to ask', async () => {
    env.EPISODES = 'on';
    const admin = await newUser('no-client', 'admin');
    const started = await startNext(admin, await finishAStory(admin), { how: 'countdown' });
    expect((await sessions.getSession(admin, started.sessionId)).episodic).toBe(false);
  });

  it('keeps a story episodic when an older app plays it later', async () => {
    env.EPISODES = 'on';
    const player = await newUser('old-app-later');
    const started = await startNextStory(player, await finishAStory(player), { how: 'countdown' });
    expect((await play(player, started.sessionId)).episode).toBe(1);
  });

  it('never changes a story already going when the switch flips', async () => {
    const player = await newUser('flip');
    const episodic = await poolSession(player, true);
    const plain = await poolSession(player, false);
    env.EPISODES = 'off';
    expect((await play(player, episodic)).episode).toBe(1);

    env.EPISODES = 'on';
    const turn = await play(player, plain);
    expect(turn.episode).toBeNull();
    const told = fake.calls.findLast((c) => c.promptName.startsWith('turn.'))!;
    expect(told.promptName).toBe('turn.generate');
    expect(told.prompt).not.toContain('episode');
  });
});

describe('a break and the rest of the loop', () => {
  it('never pauses on a beat that may end an episode, and pauses as usual in one that may not', async () => {
    const admin = await newUser('pauses', 'admin');
    // Six beats today elsewhere, so a pause is due as soon as one is allowed.
    const elsewhere = await poolSession(admin, false);
    for (let i = 0; i < 4; i += 1) await play(admin, elsewhere);
    // Past their first day (no pause before it): a first beat three days ago,
    // set aside so it's in no story told.
    const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await db.insert(storyTurns).values({
      sessionId: elsewhere,
      turnOrder: 0,
      narrativeContent: 'Long ago.',
      createdAt: longAgo,
      setAsideAt: longAgo,
    });
    const sessionId = await poolSession(admin, true);
    for (let i = 0; i < 2; i += 1) await play(admin, sessionId);

    // Beat 3 of the episode can't end it: it pauses, as any beat would.
    const third = await play(admin, sessionId, { pauses: true });
    expect(third.endsEpisode).toBe(false);
    const [paused] = (await rows(sessionId)).slice(-1);
    expect(paused.replyLater).toBe('soon');
    await expect(advanceSession(admin, sessionId, { generator: fake })).rejects.toBeInstanceOf(
      ReplyPendingError
    );
    // A reply owed is not a break.
    const waiting = await sessionResponse(admin, sessionId);
    expect(waiting.waiting).not.toBeNull();
    expect(waiting.episodeBreak).toBeNull();

    // Its reply arrives as beat 4, which may end the episode. A pause would be
    // due (the one today is moved to two days ago), and it doesn't pause.
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() - 1000) })
      .where(eq(storylineSessions.id, sessionId));
    await db.execute(
      sql`update story_turns set reply_later = null, created_at = created_at - interval '2 days' where reply_later is not null and session_id = ${sessionId}`
    );
    const fourth = await play(admin, sessionId, { pauses: true });
    expect(fourth).toMatchObject({ episode: 1, endsEpisode: true });
    const after = (await rows(sessionId)).at(-1)!;
    expect(after.replyLater).toBeNull();
    expect((await sessionResponse(admin, sessionId)).episodeBreak?.number).toBe(1);
  });

  it('keeps the break when the next beat is refused for battery', async () => {
    const player = await newUser('battery');
    const sessionId = await poolSession(player, true);
    for (let i = 0; i < 4; i += 1) await play(player, sessionId);
    expect((await sessionResponse(player, sessionId)).episodeBreak?.number).toBe(1);

    // Spend the rest of the day's battery in another story.
    const other = await poolSession(player, false);
    const otherSession = await sessions.getSession(player, other);
    await db
      .update(storylines)
      .set({ targetBeats: TURN_ENERGY_PER_DAY * 2 })
      .where(eq(storylines.id, otherSession.storylineId));
    for (let i = 4; i < TURN_ENERGY_PER_DAY; i += 1) await play(player, other);

    await expect(advanceSession(player, sessionId, { generator: fake })).rejects.toBeInstanceOf(
      RateLimitError
    );
    expect((await sessionResponse(player, sessionId)).episodeBreak?.number).toBe(1);
    const written = await db
      .select({ id: storyTurns.id })
      .from(storyTurns)
      .where(and(eq(storyTurns.sessionId, sessionId), eq(storyTurns.episode, 2)));
    expect(written).toEqual([]);
  });
});
