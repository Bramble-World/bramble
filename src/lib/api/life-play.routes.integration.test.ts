import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq, inArray } from 'drizzle-orm';

/**
 * Playing a life (the life game, unit B2a), through the real routes: dealt
 * and started, then beat after beat with `POST .../turn` and `.../answer`,
 * as an account and as a guest, streamed and not; and that an older build and
 * a player without a life are sent exactly what they were.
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
const signedIn = vi.hoisted(() => ({ clerkId: '' }));
vi.mock('@/lib/services/auth/auth.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/auth/auth.service')>();
  return {
    ...actual,
    requireClerkUserId: vi.fn(),
    clerkIdentity: vi.fn(),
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
const { lifeConsequencePrompt, lifeTurnPrompt } = await import('@/lib/ai/prompts/life-play.prompt');
const { lifeSheetSchema } = await import('@/lib/life/deal/sheet');
const { ALLOWED_PROPERTY_KEYS } = await import('@/lib/analytics/events');
const { MIN_IOS_BUILD_FOR_LIVES } = await import('@/lib/api/client-version');
const { readRoll, wireTier, TIERS } = await import('@/lib/life/roll');
const { readOutcome } = await import('@/lib/life/play');
const { dateLabelOf } = await import('@/lib/life/clock');
const { stageForAge } = await import('@/lib/life/stages');
const { MAX_STAT_STEP, statCells } = await import('@/lib/life/your-life');
const { sweepMorningTexts } = await import('@/lib/services/generation/morning-text.sweep');
const { sweepReplies } = await import('@/lib/services/generation/reply.sweep');
const { GUEST_BEAT_LIMIT } = await import('@/lib/services/sessions/energy.service');

const dealRoute = await import('@/app/api/v1/life/deal/route');
const startRoute = await import('@/app/api/v1/life/deal/start/route');
const guestsRoute = await import('@/app/api/v1/guests/route');
const storyRoute = await import('@/app/api/v1/onboarding/story/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const worldRoute = await import('@/app/api/v1/world/route');
const meLifeRoute = await import('@/app/api/v1/me/life/route');

const CLERK_A = 'user_life_play_a';
const CLERKS = [CLERK_A];

const LIFE_BUILD = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES})`;
const UNDER_GATE = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES - 1})`;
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

const turn = (sessionId: string, options?: Options) =>
  turnRoute.POST(
    request('POST', `/api/v1/sessions/${sessionId}/turn`, options),
    ctx({ sessionId })
  );
const answer = (sessionId: string, turnId: string, choiceId: string, options?: Options) =>
  answerRoute.POST(
    request('POST', `/api/v1/sessions/${sessionId}/answer`, {
      ...options,
      body: { turnId, choiceId },
    }),
    ctx({ sessionId })
  );
const readSession = (sessionId: string, options?: Options) =>
  sessionRoute.GET(request('GET', `/api/v1/sessions/${sessionId}`, options), ctx({ sessionId }));
const world = (options?: Options) =>
  worldRoute.GET(request('GET', '/api/v1/world', options), ctx({}));
const meLife = (options?: Options) =>
  meLifeRoute.GET(request('GET', '/api/v1/me/life', options), ctx({}));

/** Deals and starts a life; the session to play it on. */
async function startLife(options?: Options): Promise<{ sessionId: string; storylineId: string }> {
  const dealt = await dealRoute.POST(request('POST', '/api/v1/life/deal', options), ctx({}));
  const { deal } = await dealt.json();
  const started = await startRoute.POST(
    request('POST', '/api/v1/life/deal/start', {
      ...options,
      body: { dealId: deal.id, rerollsLeft: deal.rerollsLeft },
    }),
    ctx({})
  );
  expect(started.status).toBe(201);
  const { life } = await started.json();
  return { sessionId: life.sessionId, storylineId: life.storylineId };
}

function signInAs(clerkId: string) {
  signedIn.clerkId = clerkId;
  auth.requireClerkUserId.mockResolvedValue(clerkId);
  auth.clerkIdentity.mockResolvedValue({ email: `${clerkId}@life-play.local`, verified: true });
}

async function makeAccount(clerkId: string): Promise<string> {
  const [row] = await db
    .insert(t.users)
    .values({ clerkId, email: `${clerkId}@life-play.local` })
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

const only = (name: string) => captured.filter((c) => c.event.name === name);
const sessionRow = async (sessionId: string) =>
  (await db.select().from(t.storylineSessions).where(eq(t.storylineSessions.id, sessionId)))[0];
const turnsOf = (sessionId: string) =>
  db
    .select()
    .from(t.storyTurns)
    .where(eq(t.storyTurns.sessionId, sessionId))
    .orderBy(asc(t.storyTurns.turnOrder));
const barsOf = async (userId: string) =>
  (await db.select().from(t.playerLife).where(eq(t.playerLife.userId, userId)))[0];
/** Gives the battery back: every beat so far was played days ago. */
const rest = (sessionId: string) =>
  db
    .update(t.storyTurns)
    .set({ createdAt: new Date(Date.now() - 3 * 24 * 60 * 60_000) })
    .where(eq(t.storyTurns.sessionId, sessionId));

async function streamed(response: Response) {
  const text = await response.text();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const [eventLine, dataLine] = block.split('\n');
      return {
        event: eventLine.replace('event: ', ''),
        data: JSON.parse(dataLine.replace('data: ', '')),
      };
    });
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
  registerFixtures(getFakeGenerator());
  getFakeGenerator().calls.length = 0;
  accountA = await makeAccount(CLERK_A);
  signInAs(CLERK_A);
});

const BARS = ['happiness', 'health', 'money', 'reputation'] as const;

describe('a life, beat by beat', () => {
  it('writes the first situation: 16, on the day the life started, with nothing before it', async () => {
    const { sessionId } = await startLife();
    const before = await sessionRow(sessionId);
    getFakeGenerator().calls.length = 0;

    const res = await turn(sessionId);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(['turn', 'energy']);
    expect(body.turn.age).toBe(16);
    expect(body.turn.date).toBe(before.lifeDate);
    expect(body.turn).not.toHaveProperty('jump');
    expect(body.turn).not.toHaveProperty('result');
    expect(body.turn.choices.length).toBeGreaterThanOrEqual(2);
    expect(body.turn.episode).toBeNull();
    // Its texts are on the life's date, from someone in the life.
    expect(body.turn.surfaces[0]).toMatchObject({
      type: 'imessage_notifications',
      dateLabel: dateLabelOf(before.lifeDate!),
    });
    // What the roll runs on stays on the server.
    expect(JSON.stringify(body)).not.toMatch(/"(stakes|roll|risk|leansOn|outcome|delta|seed)"/);

    // The life's own writer, and nothing of the account in what it read.
    const calls = getFakeGenerator().calls;
    expect(calls.map((c) => c.promptName)).toEqual(['life.turn']);
    expect(calls[0].prompt).not.toContain('life-play.local');
    expect(calls[0].prompt).toContain('Age: 16');

    // Asking again returns the same beat, free.
    const again = await (await turn(sessionId)).json();
    expect(again.turn.id).toBe(body.turn.id);
    expect(again.energy.remaining).toBe(body.energy.remaining);
    expect(getFakeGenerator().calls).toHaveLength(1);

    expect(only('beat_played')).toHaveLength(1);
    expect(only('beat_played')[0].event.properties).toMatchObject({ life: true, turn_order: 1 });
  });

  it('plays 26 beats: time only moves forward, the stage turns over at 18, the bars move a little, and every choice is rolled once', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = lifeSheetSchema.parse(
      (await db.select().from(t.storylines).where(eq(t.storylines.id, storylineId)))[0].lifeSheet
    );
    const start = await sessionRow(sessionId);
    getFakeGenerator().calls.length = 0;
    captured.length = 0;

    const BEATS = 26;
    let last = {
      age: 16,
      date: start.lifeDate!,
      bars: { ...sheet.bars } as Record<string, number>,
    };
    let lastResult: unknown = undefined;
    let remaining: number | null = null;
    const seenStages = new Set<number>();
    const tiers = new Set<string>();

    for (let n = 1; n <= BEATS; n++) {
      // The battery is 20 beats a day: rest it before it runs out.
      if (n === 16) {
        await rest(sessionId);
        remaining = null;
      }
      const res = await turn(sessionId);
      expect(res.status).toBe(200);
      const { turn: beat, energy } = await res.json();

      // One battery point a beat, and none for asking again.
      if (remaining !== null) expect(energy.remaining).toBe(remaining - 1);
      remaining = energy.remaining;
      const again = await (await turn(sessionId)).json();
      expect(again.turn.id).toBe(beat.id);
      expect(again.energy.remaining).toBe(remaining);

      // Time only moves forward, and the age follows the date.
      expect(beat.age).toBeGreaterThanOrEqual(last.age);
      expect(beat.date >= last.date).toBe(true);
      if (n > 1) expect(beat.jump).toEqual({ months: 2 });
      // What came of the last choice rides on the beat after it, as it was told at the answer.
      if (n > 1) expect(beat.result).toEqual(lastResult);

      const session = await sessionRow(sessionId);
      expect(session.age).toBe(beat.age);
      expect(session.lifeDate).toBe(beat.date);
      expect(session.stage).toBe(stageForAge(beat.age).stage);
      expect(session.stage).toBe(beat.age < 18 ? 1 : 2);
      seenStages.add(session.stage!);
      // Nothing of a story's real-time machinery ever attaches.
      expect(session).toMatchObject({
        replyDueAt: null,
        replyDueKind: null,
        morningTextDueAt: null,
        episodic: false,
        endedAt: null,
        lifeStartedOn: start.lifeDate,
      });

      const pick = beat.choices[(n * 7) % beat.choices.length];
      const answered = await answer(sessionId, beat.id, pick.id);
      expect(answered.status).toBe(200);
      const told = await answered.json();
      expect(Object.keys(told)).toEqual(['turn', 'result']);
      const result = told.result;
      lastResult = result;

      // The same answer again: the same result, no second roll, no second outcome.
      const repeat = await (await answer(sessionId, beat.id, pick.id)).json();
      expect(repeat.result).toEqual(result);

      // The wire result is the stored outcome, in words.
      const [stored] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, beat.id));
      const outcome = readOutcome(stored.outcome)!;
      const [choice] = await db.select().from(t.turnChoices).where(eq(t.turnChoices.id, pick.id));
      const roll = readRoll(choice.roll)!;
      expect(TIERS).toContain(roll.tier);
      tiers.add(roll.tier);
      expect(outcome.tier).toBe(roll.tier);
      expect(result.tier).toBe(wireTier(roll.tier));
      expect(result.line).toBe(outcome.line);
      expect(result.line).toBe(result.line.toLowerCase());
      expect(result.bars).toEqual(
        outcome.bars.map((b) => ({
          bar: b.bar,
          moved: b.delta > 0 ? 'up' : 'down',
          ...(b.reason ? { reason: b.reason } : {}),
        }))
      );
      expect(result.people.map((p: { moved: string }) => p.moved)).toEqual(
        outcome.people.map((p) => p.moved)
      );
      expect(result.empties).toEqual(outcome.empties);
      expect(JSON.stringify(result)).not.toMatch(/"(delta|personId|seed)"/);

      // The bars stay in range and move at most five a beat, as the outcome says.
      const bars = await barsOf(accountA);
      for (const bar of BARS) {
        expect(bars[bar]).toBeGreaterThanOrEqual(0);
        expect(bars[bar]).toBeLessThanOrEqual(100);
        const moved = bars[bar]! - last.bars[bar];
        expect(Math.abs(moved)).toBeLessThanOrEqual(MAX_STAT_STEP);
        expect(moved).toBe(outcome.bars.find((b) => b.bar === bar)?.delta ?? 0);
      }
      // A great outcome never leaves them behind, a bad one never ahead.
      const total = outcome.bars.reduce((sum, b) => sum + b.delta, 0);
      const before = BARS.reduce((sum, bar) => sum + last.bars[bar], 0);
      const pinned = BARS.some((bar) => bars[bar] === 0 || bars[bar] === 100);
      if (roll.tier === 'great' && !pinned) expect(total).toBeGreaterThan(0);
      if ((roll.tier === 'bad' || roll.tier === 'disaster') && !pinned && before > 0) {
        expect(total).toBeLessThan(0);
      }
      last = {
        age: beat.age,
        date: beat.date,
        bars: Object.fromEntries(BARS.map((bar) => [bar, bars[bar]!])),
      };
    }

    // It got from 16 into its twenties, through the turn of the stage.
    expect([...seenStages].sort()).toEqual([1, 2]);
    expect(last.age).toBeGreaterThanOrEqual(20);
    expect(tiers.size).toBeGreaterThanOrEqual(3);

    // Every answered choice has exactly one roll, and no other choice has any.
    const turns = await turnsOf(sessionId);
    expect(turns).toHaveLength(BEATS);
    const choices = await db
      .select()
      .from(t.turnChoices)
      .where(
        inArray(
          t.turnChoices.turnId,
          turns.map((row) => row.id)
        )
      );
    for (const row of turns) {
      const rolled = choices.filter((c) => c.turnId === row.id && c.roll !== null);
      expect(rolled.map((c) => c.id)).toEqual([row.selectedChoiceId]);
      // And nothing a story's beat could carry.
      expect(row).toMatchObject({
        replyLater: null,
        episode: null,
        endsEpisode: false,
        episodeHook: null,
        writtenBySweep: false,
        free: false,
        setAsideAt: null,
        isEnding: false,
      });
      expect(row.age).not.toBeNull();
      expect(row.lifeDate).not.toBeNull();
      expect(row.consequencesGeneratedAt).not.toBeNull();
    }
    expect(only('life_outcome_rolled')).toHaveLength(BEATS);
    expect(only('beat_played')).toHaveLength(BEATS);
    for (const { event } of only('beat_played'))
      expect(event.properties).toMatchObject({ life: true });

    // One writer's call and one outcome's call a beat: nothing written twice.
    const calls = getFakeGenerator().calls;
    expect(calls.filter((c) => c.promptName === 'life.turn')).toHaveLength(BEATS);
    expect(calls.filter((c) => c.promptName === 'life.consequence')).toHaveLength(BEATS);
    // Never the story's writer, its consequences, or anything else of a story's.
    await Promise.allSettled(afterWork.splice(0));
    expect(new Set(getFakeGenerator().calls.map((c) => c.promptName))).toEqual(
      new Set(['life.turn', 'life.consequence', 'life.stage'])
    );

    // The prompt stays the same size however long the life has run.
    const sizes = calls
      .filter((c) => c.promptName === 'life.turn')
      .map((c) => c.system.length + c.prompt.length);
    expect(Math.max(...sizes)).toBeLessThan(20_000);
    expect(sizes.at(-1)!).toBeLessThan(sizes[11] + 1_500);
    // The finished stage was summed up, and later situations read the summary.
    const ended = await sessionRow(sessionId);
    expect(ended.lifeSummaries).toMatchObject({ '1': expect.any(String) });
    await rest(sessionId);
    await turn(sessionId);
    expect(getFakeGenerator().calls.at(-1)!.prompt).toContain('## Earlier stages');

    // Away for days: no morning text is set for a life, and no reply is ever due.
    const later = new Date(Date.now() + 2 * 24 * 60 * 60_000);
    await db
      .update(t.storylineSessions)
      .set({ lastActiveAt: new Date(Date.now() - 2 * 60 * 60_000), lastSeenAt: null })
      .where(eq(t.storylineSessions.id, sessionId));
    await sweepMorningTexts();
    await sweepReplies({ now: later });
    expect(await sessionRow(sessionId)).toMatchObject({ replyDueAt: null, morningTextDueAt: null });
    expect(await turnsOf(sessionId)).toHaveLength(BEATS + 1);

    // Analytics carried an enum or a number, never a word of the life.
    const words = [sheet.name, sheet.hometown.city, sheet.title, ...sheet.cast.map((m) => m.name)];
    for (const { event } of captured) {
      for (const key of Object.keys(event.properties as object)) {
        expect(ALLOWED_PROPERTY_KEYS).toContain(key);
      }
      for (const word of words) expect(JSON.stringify(event)).not.toContain(word);
    }
    expect(only('stat_moved').length).toBeGreaterThan(0);
    for (const { event } of only('stat_moved')) {
      expect(Object.keys(event.properties as object).sort()).toEqual(['bar', 'direction']);
    }
    // Mood and social are the story game's: a life never touches them.
    expect(await barsOf(accountA)).toMatchObject({ mood: 50, social: 50 });
  });

  it("streams a beat: drafts with the life's date, then the whole beat", async () => {
    const { sessionId } = await startLife();
    const session = await sessionRow(sessionId);
    const res = await turn(sessionId, { headers: { accept: 'text/event-stream' } });
    const sent = await streamed(res);
    const drafts = sent.filter((e) => e.event === 'draft').map((e) => e.data);
    const done = sent.at(-1)!;
    expect(done.event).toBe('done');
    expect(drafts.length).toBeGreaterThan(1);
    // Never choices in a draft; the texts carry the life's date.
    for (const draft of drafts) expect(draft).not.toHaveProperty('choices');
    const withTexts = drafts.find((d) => d.surfaces.length > 0);
    expect(withTexts.surfaces[0].dateLabel).toBe(dateLabelOf(session.lifeDate!));
    expect(done.data.turn).toMatchObject({ age: 16, date: session.lifeDate });
    expect(done.data.turn.surfaces).toEqual(drafts.at(-1).surfaces);
    expect(done.data.energy.remaining).toBe(19);
    expect(await turnsOf(sessionId)).toHaveLength(1);
  });

  it('costs nothing when the situation cannot be written', async () => {
    const { sessionId } = await startLife();
    getFakeGenerator().register(lifeTurnPrompt, () => {
      throw new Error('the writer is down');
    });
    const failed = await turn(sessionId);
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(await turnsOf(sessionId)).toHaveLength(0);
    expect(only('beat_played')).toHaveLength(0);

    registerFixtures(getFakeGenerator());
    const { energy } = await (await turn(sessionId)).json();
    expect(energy.remaining).toBe(19);
  });

  it('keeps the answer and the roll when the outcome cannot be written, and settles it before the next beat', async () => {
    const { sessionId } = await startLife();
    const { turn: beat } = await (await turn(sessionId)).json();
    getFakeGenerator().register(lifeConsequencePrompt, () => {
      throw new Error('the outcome writer is down');
    });
    const answered = await answer(sessionId, beat.id, beat.choices[0].id);
    expect(answered.status).toBe(200);
    expect((await answered.json()).result).toBeNull();
    const [choice] = await db
      .select()
      .from(t.turnChoices)
      .where(eq(t.turnChoices.id, beat.choices[0].id));
    const roll = readRoll(choice.roll)!;
    expect(roll).not.toBeNull();
    const bars = await barsOf(accountA);

    // The next beat settles what was owed first, from the same roll.
    registerFixtures(getFakeGenerator());
    const next = await (await turn(sessionId)).json();
    expect(next.turn.result.tier).toBe(wireTier(roll.tier));
    const [again] = await db
      .select()
      .from(t.turnChoices)
      .where(eq(t.turnChoices.id, beat.choices[0].id));
    expect(again.roll).toEqual(choice.roll);
    expect(only('life_outcome_rolled')).toHaveLength(1);
    // And it was told the outcome: the writer read "what happened".
    const writer = getFakeGenerator()
      .calls.filter((c) => c.promptName === 'life.turn')
      .at(-1)!;
    expect(writer.prompt).toContain(`Rolled: ${roll.tier}`);
    expect(writer.prompt).toContain('What happened:');
    void bars;
  });

  it('gives a guest three beats, then asks them to sign up', async () => {
    const guest = await newGuest();
    const { sessionId } = await startLife({ token: guest.token });
    for (let n = 1; n <= GUEST_BEAT_LIMIT; n++) {
      const res = await turn(sessionId, { token: guest.token });
      expect(res.status).toBe(200);
      const { turn: beat } = await res.json();
      const told = await (
        await answer(sessionId, beat.id, beat.choices[0].id, { token: guest.token })
      ).json();
      expect(told.result.line).toEqual(expect.any(String));
    }
    const wall = await turn(sessionId, { token: guest.token });
    expect(wall.status).toBe(403);
    expect((await wall.json()).error.code).toBe('SIGNUP_REQUIRED');
    expect(await turnsOf(sessionId)).toHaveLength(GUEST_BEAT_LIMIT);
    expect(only('guest_beat_played').map((c) => (c.event.properties as { n: number }).n)).toEqual([
      1, 2, 3,
    ]);

    // Enough for "you're 17, in tulsa.", for a guest too.
    const life = await (await meLife({ token: guest.token })).json();
    expect(life.life).toBeNull();
    expect(life.character).toMatchObject({
      sessionId,
      age: expect.any(Number),
      hometown: { city: expect.any(String), state: expect.any(String) },
    });
  });
});

describe('what a life-capable app is told about the life', () => {
  it('says who they are now on /me/life: age, stage, date, town, bars with which way each moved', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = lifeSheetSchema.parse(
      (await db.select().from(t.storylines).where(eq(t.storylines.id, storylineId)))[0].lifeSheet
    );
    const fresh = await (await meLife()).json();
    expect(Object.keys(fresh)).toEqual(['life', 'character']);
    expect(Object.keys(fresh.character).sort()).toEqual(
      [
        'age',
        'ambition',
        'bars',
        'date',
        'hometown',
        'name',
        'rarity',
        'sessionId',
        'stage',
        'storylineId',
        'title',
        'twist',
      ].sort()
    );
    const session = await sessionRow(sessionId);
    expect(fresh.character).toMatchObject({
      sessionId,
      storylineId,
      name: sheet.name,
      title: sheet.title,
      age: 16,
      stage: { number: 1, fromAge: 16, toAge: 17 },
      date: session.lifeDate,
      hometown: { city: sheet.hometown.city, state: sheet.hometown.state },
      rarity: sheet.rarity,
      ambition: { label: sheet.ambition.label, text: sheet.ambition.text },
      // Never the twist: its tease.
      twist: { tease: sheet.twist.tease },
    });
    for (const bar of BARS) {
      expect(fresh.character.bars[bar]).toEqual({ cells: statCells(sheet.bars[bar]), moved: null });
    }
    const sent = JSON.stringify(fresh);
    expect(sent).not.toContain(sheet.twist.text);
    for (const { hook } of sheet.stageHooks) expect(sent).not.toContain(hook);

    // After a choice: which way each bar last moved, never by how much.
    const { turn: beat } = await (await turn(sessionId)).json();
    const { result } = await (await answer(sessionId, beat.id, beat.choices[0].id)).json();
    const after = await (await meLife()).json();
    for (const bar of BARS) {
      const moved = result.bars.find((b: { bar: string }) => b.bar === bar)?.moved ?? null;
      expect(after.character.bars[bar].moved).toBe(moved);
    }
    expect(result.bars.length).toBeGreaterThan(0);
  });

  it("puts the life's clock on /world's current, which a life-capable app can play straight from", async () => {
    const { sessionId, storylineId } = await startLife();
    const body = await (await world()).json();
    expect(body.current).toMatchObject({
      sessionId,
      storylineId,
      turnsAnswered: 0,
      waiting: null,
      episodeBreak: null,
      life: { age: 16, stage: { number: 1, fromAge: 16, toAge: 17 } },
    });
    expect(body.current.life.date).toBe((await sessionRow(sessionId)).lifeDate);
    // Not a dead end: the session it names reads, and its next beat is written.
    const read = await (await readSession(sessionId)).json();
    expect(read.session).toMatchObject({ state: 'awaiting_turn', turn: null });
    expect((await turn(sessionId)).status).toBe(200);
    const open = await (await readSession(sessionId)).json();
    expect(open.session.state).toBe('awaiting_answer');
    expect(open.session.turn).toMatchObject({ age: 16 });
  });
});

describe('an older build, and a player without a life', () => {
  /** Plays a guest's first story through two beats on `build`, and reads everything back. */
  async function playStory(build: string) {
    const guest = await newGuest();
    const as = { build, token: guest.token };
    const named = await storyRoute.POST(
      request('POST', '/api/v1/onboarding/story', {
        ...as,
        body: { openingId: 'are_you_up', relationship: 'ex', name: 'Jordan', pronouns: 'she' },
      }),
      ctx({})
    );
    expect(named.status).toBe(201);
    const { story } = await named.json();
    const answered = await (
      await answer(story.sessionId, story.turn.id, story.turn.choices[0].id, as)
    ).json();
    const next = await (await turn(story.sessionId, as)).json();
    await Promise.allSettled(afterWork.splice(0));
    return {
      guest,
      story,
      answered,
      next,
      session: await (await readSession(story.sessionId, as)).text(),
      world: await (await world(as)).text(),
      life: await (await meLife(as)).text(),
    };
  }
  /**
   * A response's shape: every key, in order, whatever the values are. An
   * array is its first item's shape (which of a guest's openings they were
   * dealt changes how many texts and whether a choice has a reply).
   */
  const shape = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.slice(0, 1).map(shape)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]))
        : '';

  it('are sent exactly what they were: the same keys, the same words, nothing of the life game', async () => {
    const old = await playStory(OLD_BUILD);

    // The exact shapes these routes had before a life could be played.
    expect(Object.keys(old.answered)).toEqual(['turn']);
    expect(Object.keys(old.next)).toEqual(['turn', 'energy']);
    const turnKeys = [
      'id',
      'headline',
      'narrative',
      'isEnding',
      'choices',
      'surfaces',
      'episode',
      'typable',
    ];
    expect(Object.keys(old.answered.turn)).toEqual(turnKeys);
    expect(Object.keys(old.next.turn).filter((k) => k !== 'remembered')).toEqual(turnKeys);
    expect(Object.keys(old.next.turn.choices[0])).toEqual([
      'id',
      'label',
      'description',
      'reply',
      'act',
      'typed',
    ]);
    expect(Object.keys(JSON.parse(old.life))).toEqual(['life']);
    expect(Object.keys(JSON.parse(old.world).current)).toEqual([
      'sessionId',
      'storylineId',
      'storylineTitle',
      'turnsAnswered',
      'lastActiveAt',
      'waiting',
      'episodeBreak',
    ]);
    for (const sent of [
      JSON.stringify(old.answered),
      JSON.stringify(old.next),
      old.session,
      old.world,
      old.life,
    ]) {
      expect(sent).not.toMatch(
        /"(age|date|jump|result|character|stage|bars|stakes|roll|outcome|lifeDate|tier)"/
      );
    }

    // The story's own writer and consequences, and never the life's.
    const names = new Set(getFakeGenerator().calls.map((c) => c.promptName));
    expect([...names].some((name) => name.startsWith('life.'))).toBe(false);
    expect(only('life_outcome_rolled')).toHaveLength(0);
    expect(only('stat_moved')).toHaveLength(0);
    for (const { event } of only('beat_played'))
      expect(event.properties).not.toHaveProperty('life');
    // No roll, no stakes, no life columns on a story's rows.
    const turns = await turnsOf(old.story.sessionId);
    for (const row of turns) {
      expect(row).toMatchObject({ age: null, lifeDate: null, jumpMonths: null, outcome: null });
    }
    const choices = await db
      .select()
      .from(t.turnChoices)
      .where(
        inArray(
          t.turnChoices.turnId,
          turns.map((row) => row.id)
        )
      );
    for (const row of choices) expect(row).toMatchObject({ stakes: null, roll: null });

    // A build that plays lives, for a player with no life: the same story
    // read by it and by the build just under the gate, byte for byte.
    for (const [read, path] of [
      [readSession, `/sessions/${old.story.sessionId}`],
      [world, '/world'],
      [meLife, '/me/life'],
    ] as const) {
      const as = (build: string) => ({ build, token: old.guest.token });
      const call = (build: string) =>
        path.startsWith('/sessions')
          ? readSession(old.story.sessionId, as(build))
          : (read as typeof world)(as(build));
      const under = await (await call(UNDER_GATE)).text();
      const over = await (await call(LIFE_BUILD)).text();
      expect(over).toBe(under);
    }
    // And played by it: the same calls to the same writers, and the same
    // keys back, in the same order (the opening's words are dealt per guest).
    getFakeGenerator().calls.length = 0;
    const under = await playStory(UNDER_GATE);
    const underCalls = getFakeGenerator().calls.map((c) => c.promptName);
    getFakeGenerator().calls.length = 0;
    const over = await playStory(LIFE_BUILD);
    expect(getFakeGenerator().calls.map((c) => c.promptName)).toEqual(underCalls);
    // What a beat is on differs from beat to beat, so its surfaces are left out.
    const keys = (body: { turn: object }) =>
      JSON.stringify(shape({ ...body, turn: { ...body.turn, surfaces: [] } }));
    expect(keys(over.answered)).toBe(keys(under.answered));
    expect(keys(over.next)).toBe(keys(under.next));
    expect(JSON.stringify(shape(JSON.parse(over.world)))).toBe(
      JSON.stringify(shape(JSON.parse(under.world)))
    );
    expect(over.life).toBe(under.life);
  });

  it('are sent nothing of the life even on a life: an older build reads its beats as plain beats', async () => {
    const { sessionId } = await startLife();
    const { turn: beat } = await (await turn(sessionId)).json();
    const old = { build: OLD_BUILD };
    const told = await (await answer(sessionId, beat.id, beat.choices[0].id, old)).json();
    expect(Object.keys(told)).toEqual(['turn']);
    const next = await (await turn(sessionId, old)).json();
    for (const sent of [
      JSON.stringify(told),
      JSON.stringify(next),
      await (await readSession(sessionId, old)).text(),
      await (await world(old)).text(),
      await (await meLife(old)).text(),
    ]) {
      expect(sent).not.toMatch(/"(age|date|jump|result|character|life)":\s*[{"\d]/);
    }
  });
});
