import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';

/**
 * A life's stages, deaths in its cast, how it ends and what comes after (the
 * life game, unit B3), through the real routes.
 *
 * Against a real database and the fake generator. Clerk is stubbed (guest
 * tokens are real), and the analytics sink is a list. Every fixture is built
 * from the cast the test is given, never an assumed name: a deal can have no
 * adult in the family at all.
 */
const captured: Array<{ userId: string; event: { name: string; properties: unknown } }> = [];

const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));
// The seed an answer is rolled from, when a test needs a typed reply to roll
// a tier (a typed reply's roll can't be stored before it is answered).
const nextSeed = vi.hoisted(() => ({ value: null as number | null }));
vi.mock('@/lib/life/deal/rng', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/life/deal/rng')>();
  return { ...real, newSeed: () => nextSeed.value ?? real.newSeed() };
});
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  // The phone's apps on, so a life's texts have their threads.
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      PHONE_APPS: 'on',
      LIFE_SCREEN: 'on',
      LIFE_STATE: 'on',
    },
  };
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
const { LIFE_CHOICE_BLANK, LIFE_TURN_BLANK, lifeConsequencePrompt, lifeTurnPrompt } =
  await import('@/lib/ai/prompts/life-play.prompt');
const { lifeEndingPrompt } = await import('@/lib/ai/prompts/life-ending.prompt');
const { lifeSheetSchema } = await import('@/lib/life/deal/sheet');
const { MIN_IOS_BUILD_FOR_LIVES } = await import('@/lib/api/client-version');
const { readOutcome } = await import('@/lib/life/play');
const { readMarks } = await import('@/lib/life/marks');
const { readRoll } = await import('@/lib/life/roll');
const { createRng } = await import('@/lib/life/deal/rng');
const { stageForAge, LIFE_STAGES } = await import('@/lib/life/stages');
const { monthsBetween } = await import('@/lib/life/clock');
const { stageEndsOn } = await import('@/lib/life/stage-end');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { TURNING_POINT_BY, TURNING_POINT_FROM } = await import('@/lib/life/stage-end');
const { FINAL_AGE_MAX, FINAL_AGE_MIN } = await import('@/lib/life/life-end');
const { HEALTH_CRISIS_AGAIN_AFTER } = await import('@/lib/life/life-end');
const { CRISIS_AGAIN_AFTER } = await import('@/lib/life/guard');
const { leaksTwist } = await import('@/lib/life/guard');
const { twistPlayTells } = await import('@/lib/life/twist-play-tells');
const { GUEST_BEAT_LIMIT } = await import('@/lib/services/sessions/energy.service');
const lifePlay = await import('@/lib/services/life/play.service');
const sessionsService = await import('@/lib/services/sessions/sessions.service');
const { StageBreakError } = await import('@/lib/utils/errors');
const { readLifeEnd } = await import('@/lib/life/ending');
const turnsService = await import('@/lib/services/generation/turns.service');
const endingService = await import('@/lib/services/endings/ending.service');
const { endingsOwed, sweepEndings } = await import('@/lib/services/endings/ending.sweep');
const { castsOwed } = await import('@/lib/services/life/cast.sweep');
const { currentCastsOwed } = await import('@/lib/services/life/cast.backfill');
const sessionReader = await import('@/lib/services/sessions/sessions.reader');
const { nextStoryFor } = await import('@/lib/services/pool/next.service');
const { fadeLifePeople } = await import('@/lib/services/life/fade.service');
const { USER_OWNED_TABLES } = await import('@/lib/services/guests/guests.claim');
type LifeTurnVars = import('@/lib/ai/prompts/life-play.prompt').LifeTurnVars;
type LifeTurnOutput = import('@/lib/ai/prompts/life-play.prompt').LifeTurnOutput;
type LifeConsequenceVars = import('@/lib/ai/prompts/life-play.prompt').LifeConsequenceVars;
type LifeConsequenceOutput = import('@/lib/ai/prompts/life-play.prompt').LifeConsequenceOutput;

const dealRoute = await import('@/app/api/v1/life/deal/route');
const rerollRoute = await import('@/app/api/v1/life/deal/reroll/route');
const startRoute = await import('@/app/api/v1/life/deal/start/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const nextRoute = await import('@/app/api/v1/sessions/[sessionId]/next/route');
const worldRoute = await import('@/app/api/v1/world/route');
const meLifeRoute = await import('@/app/api/v1/me/life/route');
const pastLifeRoute = await import('@/app/api/v1/me/life/past/[sessionId]/route');
const storylineRoute = await import('@/app/api/v1/storylines/[storylineId]/route');
const personRoute = await import('@/app/api/v1/people/[personId]/route');
const textsRoute = await import('@/app/api/v1/me/phone/texts/route');
const textThreadRoute = await import('@/app/api/v1/me/phone/texts/[personId]/route');
const guestsRoute = await import('@/app/api/v1/guests/route');
const claimRoute = await import('@/app/api/v1/guests/claim/route');

const CLERK_A = 'user_life_endings_a';
const CLERK_B = 'user_life_endings_b';
const CLERKS = [CLERK_A, CLERK_B];
const guestIds: string[] = [];
let ipCounter = 0;

const LIFE_BUILD = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES})`;
const UNDER_GATE = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES - 1})`;

const BASE = 'http://api.test';
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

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
const session = async (sessionId: string, options?: Options) =>
  (
    await (
      await sessionRoute.GET(
        request('GET', `/api/v1/sessions/${sessionId}`, options),
        ctx({ sessionId })
      )
    ).json()
  ).session;
const world = async (options?: Options) =>
  (await worldRoute.GET(request('GET', '/api/v1/world', options), ctx({}))).json();
const meLife = async (options?: Options) =>
  (await meLifeRoute.GET(request('GET', '/api/v1/me/life', options), ctx({}))).json();
const pastLife = (sessionId: string, options?: Options) =>
  pastLifeRoute.GET(
    request('GET', `/api/v1/me/life/past/${sessionId}`, options),
    ctx({ sessionId })
  );
const deal = async (options?: Options) =>
  dealRoute.POST(request('POST', '/api/v1/life/deal', options), ctx({}));

/** Deals and starts a life; the session to play it on. */
async function startLife(options?: Options): Promise<{ sessionId: string; storylineId: string }> {
  const dealt = await deal(options);
  const { deal: open } = await dealt.json();
  const started = await startRoute.POST(
    request('POST', '/api/v1/life/deal/start', {
      ...options,
      body: { dealId: open.id, rerollsLeft: open.rerollsLeft },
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
  auth.clerkIdentity.mockResolvedValue({ email: `${clerkId}@life-endings.local`, verified: true });
}

/** An admin: the battery never runs out, so a whole life can be played in one test. */
async function makeAccount(clerkId: string, role: 'admin' | 'player' = 'admin'): Promise<string> {
  const [row] = await db
    .insert(t.users)
    .values({ clerkId, email: `${clerkId}@life-endings.local`, role })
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
const props = (name: string) => only(name).map((c) => c.event.properties as Record<string, never>);
const sessionRow = async (sessionId: string) =>
  (await db.select().from(t.storylineSessions).where(eq(t.storylineSessions.id, sessionId)))[0];
const turnsOf = (sessionId: string) =>
  db
    .select()
    .from(t.storyTurns)
    .where(eq(t.storyTurns.sessionId, sessionId))
    .orderBy(asc(t.storyTurns.turnOrder));
const sheetOf = async (storylineId: string) =>
  lifeSheetSchema.parse(
    (await db.select().from(t.storylines).where(eq(t.storylines.id, storylineId)))[0].lifeSheet
  );
/** The life's cast but the character, with each one's person. */
const castOf = (storylineId: string) =>
  db
    .select({
      characterId: t.characters.id,
      personId: t.characters.personId,
      name: t.persons.name,
      lifeKind: t.characters.lifeKind,
      bornAtAge: t.characters.bornAtAge,
      diedAtAge: t.characters.diedAtAge,
      diedOn: t.characters.diedOn,
    })
    .from(t.characters)
    .innerJoin(t.persons, eq(t.persons.id, t.characters.personId))
    .where(and(eq(t.characters.storylineId, storylineId), eq(t.persons.isSelf, false)));

async function settleAfterWork() {
  // Work scheduled after a response can schedule more: until none is left.
  while (afterWork.length) await Promise.allSettled(afterWork.splice(0));
}

async function cleanUp() {
  await settleAfterWork();
  await db.delete(t.users).where(inArray(t.users.clerkId, CLERKS));
  if (guestIds.length) await db.delete(t.users).where(inArray(t.users.id, guestIds));
  guestIds.length = 0;
}

let accountA: string;
const settleDefaults = { ...turnsService.lifeSettleTimes };
const oddsDefaults = { ...lifePlay.lifeEndOdds };

/** A choice as the situation writer marks it. */
const option = (
  label: string,
  over: Partial<LifeTurnOutput['choices'][number]> = {}
): LifeTurnOutput['choices'][number] => ({
  label,
  description: null,
  reply: null,
  risk: 'some',
  leansOn: null,
  involvesCharacterId: null,
  usesGift: false,
  romance: 'none',
  ...LIFE_CHOICE_BLANK,
  ...over,
});

/** A plain situation, asking for a year since the last, with anything in `over` in its place. */
const situation = (vars: LifeTurnVars, over: Partial<LifeTurnOutput> = {}): LifeTurnOutput => ({
  ...LIFE_TURN_BLANK,
  kind: vars.decision.fork ? 'fork' : vars.crisis.length ? 'crisis' : 'temptation',
  // The twist comes out when it must, as a writer that follows the prompt does.
  revealsTwist: vars.decision.mustReveal === true,
  // A year on, or what the stage allows when that is less.
  sinceAmount: Math.min(12, monthsBetween(vars.date, vars.decision.latest.date)),
  sinceUnit: 'months',
  headline: 'Something comes up.',
  surfaceKind: 'none',
  clockTime: null,
  notifications: [],
  narrative: 'You have to decide.',
  choices: vars.decision.fork
    ? [
        option('take the first', {
          risk: 'risky',
          hint: 'a long shot',
          fact: 'you took the first',
        }),
        option('take the second', {
          risk: 'safe',
          hint: 'the safe one',
          fact: 'you took the second',
        }),
      ]
    : [option('say yes', { risk: 'risky' }), option('say no', { risk: 'safe' })],
  ...over,
});

/** A plain outcome that agrees with any tier closely enough for `fitToTier` to finish. */
const outcome = (over: Partial<LifeConsequenceOutput> = {}): LifeConsequenceOutput => ({
  line: 'It went how it went.',
  happinessStep: 1,
  happinessReason: 'relief',
  healthStep: null,
  healthReason: null,
  moneyStep: null,
  moneyReason: null,
  moneyCategory: null,
  reputationStep: null,
  reputationReason: null,
  standing: [],
  facts: [],
  newPeople: [],
  castChanges: [],
  ...over,
});

/** Words that give this life's twist away, as its tells read them. */
function twistLeak(sheet: { twist: { label: string; text: string } }): string {
  const tells = twistPlayTells(sheet as never);
  const said = [`The truth is ${sheet.twist.label}.`, sheet.twist.text].find((words) =>
    leaksTwist(tells, [words])
  );
  if (!said) throw new Error('no words of this twist trip its tells');
  return said;
}

const turnCalls = () => getFakeGenerator().calls.filter((c) => c.promptName === 'life.turn');
const outcomeCalls = () =>
  getFakeGenerator().calls.filter((c) => c.promptName === 'life.consequence');
const endingCalls = () => getFakeGenerator().calls.filter((c) => c.promptName === 'life.ending');
const storyEndingCalls = () =>
  getFakeGenerator().calls.filter((c) => /^ending/.test(c.promptName) || c.promptName === 'ending');
const turnFixture = (
  write: (vars: LifeTurnVars, n: number) => Partial<LifeTurnOutput> = () => ({})
) => {
  let n = 0;
  getFakeGenerator().register(lifeTurnPrompt, ({ vars }) => situation(vars, write(vars, n++)));
};
const outcomeFixture = (
  write: (vars: LifeConsequenceVars) => Partial<LifeConsequenceOutput> = () => ({})
) => getFakeGenerator().register(lifeConsequencePrompt, ({ vars }) => outcome(write(vars)));

/** Puts the life's clock where the character is `age`, `months` past that birthday. */
async function ageTo(sessionId: string, age: number, months = 0) {
  const row = await sessionRow(sessionId);
  const [y, m, d] = row.lifeStartedOn!.split('-').map(Number);
  const total = (age - 16) * 12 + months + (m - 1);
  const date = `${y + Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-${String(Math.min(d, 28)).padStart(2, '0')}`;
  await db
    .update(t.storylineSessions)
    .set({ age, stage: stageForAge(age).stage, lifeDate: date })
    .where(eq(t.storylineSessions.id, sessionId));
}

type Beat = {
  id: string;
  age: number;
  date: string;
  isEnding: boolean;
  endsStage?: true;
  last?: true;
  fork?: true;
  jump?: { months: number };
  choices: Array<{ id: string; label: string }>;
};
type Told = {
  result: null | {
    tier: string;
    line: string | null;
    died?: Array<{
      person: { id: string; name: string };
      relationship: string | null;
      bornYear: number | null;
      diedYear: number;
    }>;
    loss?: true;
    ended?: { reason: string };
  };
  stageBreak?: {
    stage: { number: number };
    nextStage: { number: number };
    nextAge: number;
    hook: string;
    recap: { choices: Array<{ label: string; line: string; age: number }>; bars: object };
  } | null;
  lifeEnd?: { reason: string; age: number; stage: { number: number }; bars: object } | null;
};

/** Asks for the next beat, going on from a stage break when the life is at one. */
async function nextBeat(sessionId: string, options?: Options): Promise<Response> {
  const res = await turn(sessionId, options);
  if (res.status !== 409) return res;
  const body = await res.json();
  if (body.error.code !== 'STAGE_BREAK') return Response.json(body, { status: 409 });
  return turn(sessionId, { ...options, body: { how: 'tap' } });
}

/** Plays one beat: asks for it and answers it with its `pick`th choice. */
async function playOne(sessionId: string, pick = 1, options?: Options) {
  const res = await nextBeat(sessionId, options);
  expect(res.status).toBe(200);
  const { turn: beat } = (await res.json()) as { turn: Beat };
  if (beat.isEnding) return { beat, told: null };
  const answered = await answer(
    sessionId,
    beat.id,
    beat.choices[pick % beat.choices.length].id,
    options
  );
  expect(answered.status).toBe(200);
  return { beat, told: (await answered.json()) as Told };
}

/** Plays until `stop` says so (or the life ends), at most `most` beats. */
async function playUntil(
  sessionId: string,
  stop: (played: { beat: Beat; told: Told | null }) => boolean,
  most = 40,
  pick = 1
) {
  const played: Array<{ beat: Beat; told: Told | null }> = [];
  for (let i = 0; i < most; i++) {
    const one = await playOne(sessionId, pick);
    played.push(one);
    if (one.beat.isEnding || one.told?.lifeEnd || stop(one)) break;
  }
  return played;
}

/** Stores the roll a choice will be given, so the answer comes to this. */
async function rollsAs(choiceId: string, tier: string, risk = 'risky', seed = 7) {
  await db
    .update(t.turnChoices)
    .set({ roll: { tier, seed, risk, longShot: false } })
    .where(eq(t.turnChoices.id, choiceId));
}

/** Asks for a beat and answers its risky choice with the roll given. */
async function playRolled(sessionId: string, tier: string, options?: Options) {
  const res = await nextBeat(sessionId, options);
  expect(res.status).toBe(200);
  const { turn: beat } = (await res.json()) as { turn: Beat };
  await rollsAs(beat.choices[0].id, tier);
  const answered = await answer(sessionId, beat.id, beat.choices[0].id, options);
  expect(answered.status).toBe(200);
  return { beat, told: (await answered.json()) as Told };
}

beforeAll(cleanUp);
afterAll(cleanUp);

beforeEach(async () => {
  await cleanUp();
  vi.clearAllMocks();
  captured.length = 0;
  registerFixtures(getFakeGenerator());
  turnFixture();
  outcomeFixture();
  getFakeGenerator().calls.length = 0;
  Object.assign(turnsService.lifeSettleTimes, settleDefaults);
  Object.assign(lifePlay.lifeEndOdds, oddsDefaults);
  nextSeed.value = null;
  accountA = await makeAccount(CLERK_A);
  signInAs(CLERK_A);
});

describe('how a stage ends', () => {
  it("lands on the writer's turning point from the 12th situation, never before, and breaks there", async () => {
    const { sessionId } = await startLife();
    // A writer that calls every situation the turning point.
    turnFixture(() => ({ endsStage: true, stageHook: 'You leave town with one bag.' }));

    const played = await playUntil(sessionId, (p) => !!p.told?.stageBreak);
    // Its mark counts only where one may land: the 12th, not the 1st.
    expect(played).toHaveLength(TURNING_POINT_FROM);
    expect(played.slice(0, -1).every((p) => p.beat.endsStage === undefined)).toBe(true);
    const last = played.at(-1)!;
    expect(last.beat.endsStage).toBe(true);
    // The whole first stage is lived at 16 and 17: the clock never left it.
    expect(played.every((p) => p.beat.age <= 17)).toBe(true);
    expect(played.at(-1)!.beat.age).toBe(17);

    // The break: which stage ended, what is next, a hook and a recap.
    expect(last.told!.stageBreak).toMatchObject({
      stage: { number: 1, fromAge: 16, toAge: 17 },
      nextStage: { number: 2, fromAge: 18 },
      nextAge: 18,
      hook: 'you leave town with one bag.',
    });
    const recap = last.told!.stageBreak!.recap;
    expect(recap.choices.length).toBeGreaterThan(0);
    expect(recap.choices.length).toBeLessThanOrEqual(3);
    for (const choice of recap.choices) {
      expect(['say yes', 'say no', 'take the first', 'take the second']).toContain(choice.label);
      expect(choice.line).toBeTruthy();
      expect(choice.age).toBeLessThanOrEqual(17);
    }
    expect(Object.keys(recap.bars).sort()).toEqual(['happiness', 'health', 'money', 'reputation']);
    for (const moved of Object.values(recap.bars)) expect(['up', 'down', 'level']).toContain(moved);

    // The session says the same, and `/world` says the life is at a break.
    const read = await session(sessionId);
    expect(read.state).toBe('awaiting_turn');
    expect(read.turn).toBeNull();
    expect(read.stageBreak).toEqual(last.told!.stageBreak);
    expect(read.lifeEnd).toBeNull();
    expect((await world()).current.life).toMatchObject({ stageBreak: true });
    expect(props('stage_ended')).toEqual([{ stage: 1, situations: TURNING_POINT_FROM }]);

    // Nothing is written until the app asks to go on: 409, and no beat.
    const before = (await turnsOf(sessionId)).length;
    const held = await turn(sessionId);
    expect(held.status).toBe(409);
    expect((await held.json()).error.code).toBe('STAGE_BREAK');
    expect(await turnsOf(sessionId)).toHaveLength(before);

    // The stage's summary was written at the break, after the answer.
    await settleAfterWork();
    const summaries = (await sessionRow(sessionId)).lifeSummaries as Record<string, string>;
    expect(summaries['1']).toBeTruthy();
    expect(summaries['1'].length).toBeLessThanOrEqual(700);

    // Asked for with `how`: the next stage's first beat, at its first age.
    const on = await turn(sessionId, { body: { how: 'countdown' } });
    expect(on.status).toBe(200);
    const { turn: first } = await on.json();
    expect(first.age).toBe(18);
    expect(first.jump.months).toBeGreaterThanOrEqual(1);
    expect((await sessionRow(sessionId)).stage).toBe(2);
    expect(props('stage_started')).toEqual([{ stage: 2, how: 'countdown' }]);
    expect(turnCalls().at(-1)!.prompt).toMatch(/A new stage of the life starts here/);
    // The break is over.
    expect((await session(sessionId)).stageBreak).toBeNull();
    expect((await world()).current.life.stageBreak).toBeUndefined();
  }, 120_000);

  it('is forced at the 16th situation when the writer never marks one, with a hook of our own', async () => {
    const { sessionId } = await startLife();
    const played = await playUntil(sessionId, (p) => !!p.told?.stageBreak);
    expect(played).toHaveLength(TURNING_POINT_BY);
    expect(played.at(-1)!.beat.endsStage).toBe(true);
    expect(played.every((p) => p.beat.age <= 17)).toBe(true);
    expect(played.at(-1)!.told!.stageBreak!.hook).toBe("you're 18 now.");
    // The writer was told it may from the 12th, and must at the 16th.
    const told = turnCalls().map((c) =>
      /must be the turning point/.test(c.prompt)
        ? 'must'
        : /may be the turning point/.test(c.prompt)
          ? 'may'
          : 'no'
    );
    expect(told.slice(0, TURNING_POINT_FROM - 1).every((s) => s === 'no')).toBe(true);
    expect(told.at(-1)).toBe('must');
    expect(told.slice(TURNING_POINT_FROM - 1, -1).every((s) => s === 'may')).toBe(true);
  }, 120_000);

  it('costs a normal decision to go on, and nothing to be refused', async () => {
    // Not an admin: the battery counts.
    await db.update(t.users).set({ role: 'player' }).where(eq(t.users.id, accountA));
    const { sessionId } = await startLife();
    turnFixture(() => ({ endsStage: true }));
    // Play to the break with the battery topped up as it goes.
    for (let i = 0; i < TURNING_POINT_FROM; i++) {
      await playOne(sessionId);
      await db
        .update(t.storyTurns)
        .set({ createdAt: new Date(Date.now() - 3 * 24 * 60 * 60_000) })
        .where(eq(t.storyTurns.sessionId, sessionId));
    }
    const before = (await world()).energy.remaining;
    expect((await turn(sessionId)).status).toBe(409);
    expect((await world()).energy.remaining).toBe(before);
    expect((await turn(sessionId, { body: { how: 'tap' } })).status).toBe(200);
    expect((await world()).energy.remaining).toBe(before - 1);
  }, 120_000);

  it('brings the twist out before the second stage can end, and keeps its forks', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 18);
    // A writer that never reveals on its own and always calls the turning point.
    turnFixture((vars) => ({ endsStage: true, revealsTwist: vars.decision.mustReveal === true }));

    // Eleven situations in, it is still unsaid, and the stage has not ended.
    const early = await playUntil(sessionId, (p) => !!p.told?.stageBreak, TURNING_POINT_FROM - 1);
    expect(early).toHaveLength(TURNING_POINT_FROM - 1);
    expect(early.some((p) => p.told?.stageBreak)).toBe(false);
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
    // The 12th situation is the reveal, so the turning point is the 13th.
    const twelfth = await playOne(sessionId);
    expect(turnCalls().at(-1)!.prompt).toMatch(/not the turning point/);
    expect(twelfth.beat.endsStage).toBeUndefined();
    expect(twelfth.told!.stageBreak).toBeUndefined();
    expect((await sessionRow(sessionId)).twistRevealedAt).not.toBeNull();
    const thirteenth = await playOne(sessionId);
    expect(thirteenth.beat.endsStage).toBe(true);
    expect(thirteenth.told!.stageBreak).toMatchObject({ stage: { number: 2 }, nextAge: 25 });
    const played = [...early, twelfth, thirteenth];
    // The stage still had its forks, each a fact kept.
    expect(played.filter((p) => p.beat.fork).length).toBeGreaterThanOrEqual(2);
    void storylineId;
  }, 120_000);

  it("never says the twist in a break's hook while it is unsaid", async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    const said = twistLeak(sheet);
    // A writer that gives the twist away in the hook, until it is told not to.
    turnFixture((vars) => ({
      endsStage: true,
      stageHook:
        vars.decision.turning === 'no' ? null : vars.decision.refused ? 'you leave.' : said,
      revealsTwist: false,
    }));
    const played = await playUntil(sessionId, (p) => !!p.told?.stageBreak);
    // Thrown away and written again, told why.
    expect(turnCalls().length).toBe(played.length + 1);
    expect(turnCalls().at(-1)!.prompt).toMatch(/thrown away/);
    const hook = played.at(-1)!.told!.stageBreak!.hook;
    expect(hook).toBe('you leave.');
    expect(leaksTwist(twistPlayTells(sheet), [hook])).toBe(false);
    for (const row of await turnsOf(sessionId)) {
      expect(leaksTwist(twistPlayTells(sheet), [readMarks(row.lifeMarks).hook ?? ''])).toBe(false);
    }
  }, 120_000);
});

describe('the break, as the two places that check it see it', () => {
  it("agrees at every step: what `lifeTail` says is a break is what the beat's writer refuses, and nothing else", async () => {
    const { sessionId } = await startLife();
    turnFixture((vars) => ({ endsStage: (vars.decision.turning ?? 'no') !== 'no' }));
    const sessionOf = async () => (await sessionsService.getSession(accountA, sessionId)) as never;
    /** What the writer itself does when asked with no `how`. */
    const writerRefuses = async () => {
      try {
        await lifePlay.generateLifeTurn(accountA, await sessionOf());
        return false;
      } catch (error) {
        if (error instanceof StageBreakError) return true;
        throw error;
      }
    };
    const seen: boolean[] = [];
    // A whole stage, its break, and into the next: asked before every beat.
    for (let i = 0; i < TURNING_POINT_FROM + 3; i++) {
      const tail = await lifePlay.lifeTail(sessionId);
      const refused = await writerRefuses();
      expect(refused).toBe(tail!.atBreak);
      seen.push(refused);
      // Not refused: the writer wrote the beat, which is now open. Answer it.
      // Refused: start the next stage, as the app does.
      const res = await nextBeat(sessionId);
      expect(res.status).toBe(200);
      const { turn: beat } = await res.json();
      await answer(sessionId, beat.id, beat.choices[0].id);
    }
    // One break in it, after the 12th situation, and none before or after.
    expect(seen).toEqual([...Array(TURNING_POINT_FROM).fill(false), true, false, false]);

    // The last stage's turning point is never a break, for either.
    await ageTo(sessionId, 70);
    const rows = await turnsOf(sessionId);
    await db
      .update(t.storyTurns)
      .set({ lifeMarks: { endsStage: true }, age: 70 })
      .where(eq(t.storyTurns.id, rows.at(-1)!.id));
    expect((await lifePlay.lifeTail(sessionId))!.atBreak).toBe(false);
    expect(await writerRefuses()).toBe(false);
  }, 240_000);
});

describe('deaths in the cast', () => {
  /** Makes one of the cast old enough that they are certain to die. */
  async function veryOld(storylineId: string, skip = 0) {
    const cast = await castOf(storylineId);
    const member = cast.filter((c) => c.lifeKind !== 'child')[skip];
    // Born 95 years before the character: 111 when the character is 16.
    await db
      .update(t.characters)
      .set({ bornAtAge: -95 })
      .where(eq(t.characters.id, member.characterId));
    return member;
  }

  it('makes one due as a situation, stamps it, and the result says who and when', async () => {
    const { sessionId, storylineId } = await startLife();
    const dying = await veryOld(storylineId);
    // The first situation is never a death.
    await playOne(sessionId);
    expect((await castOf(storylineId)).every((c) => c.diedAtAge === null)).toBe(true);

    const { beat, told } = await playOne(sessionId);
    // The writer was told who, and that they send nothing.
    const prompt = turnCalls().at(-1)!.prompt;
    expect(prompt).toContain(`In this situation ${dying.name}`);
    expect(prompt).toMatch(/dies, of age or illness, off the page/);
    // Stamped on the character, with the age and the date of the beat.
    const after = (await castOf(storylineId)).find((c) => c.characterId === dying.characterId)!;
    expect(after.diedAtAge).toBe(beat.age);
    expect(after.diedOn).toBe(beat.date);
    const row = (await turnsOf(sessionId)).find((r) => r.id === beat.id)!;
    expect(readMarks(row.lifeMarks).died).toBe(dying.characterId);

    // The result: who, what they were, the years, and that it is a loss.
    const started = (await sessionRow(sessionId)).lifeStartedOn!;
    expect(told!.result!.loss).toBe(true);
    expect(told!.result!.died).toEqual([
      {
        person: { id: dying.personId, name: dying.name, isSelf: false },
        relationship: expect.anything(),
        bornYear: Number(started.slice(0, 4)) - 16 - 95,
        diedYear: Number(beat.date.slice(0, 4)),
      },
    ]);
    // The outcome writer was told who died.
    expect(outcomeCalls().at(-1)!.prompt).toContain(`Died in this situation: ${dying.name}`);
    expect(props('life_cast_died')).toEqual([{ n: 1 }]);

    // The next situation: they are listed as dead, not among the living.
    await playOne(sessionId);
    const next = turnCalls().at(-1)!.prompt;
    expect(next).toMatch(new RegExp(`## People who have died\\n- ${dying.name}`));
    expect(next).toContain('Nobody dies in this situation.');
    // The result of the death is read again from what is stored.
    const read = await session(sessionId);
    const again = read.history.find((h: { turn: { id: string } }) => h.turn.id !== beat.id);
    expect(again).toBeTruthy();
  }, 120_000);

  it('keeps them in the cast and their thread as someone who has died, read only', async () => {
    const { sessionId, storylineId } = await startLife();
    const dying = await veryOld(storylineId);
    // They text first, so there is a thread to keep.
    turnFixture((vars, n) =>
      n === 0
        ? {
            surfaceKind: 'imessage_notifications',
            clockTime: '9:14',
            notifications: [
              {
                senderCharacterId: shortId(dying.characterId),
                text: 'call me when you can',
              },
            ] as never,
          }
        : {}
    );
    await playOne(sessionId);
    const { beat } = await playOne(sessionId);
    const when = { year: Number(beat.date.slice(0, 4)), month: Number(beat.date.slice(5, 7)) };

    const storyline = await (
      await storylineRoute.GET(
        request('GET', `/api/v1/storylines/${storylineId}`),
        ctx({ storylineId })
      )
    ).json();
    const member = storyline.storyline.cast.find((c: { id: string }) => c.id === dying.personId);
    expect(member).toMatchObject({ died: when, bornYear: expect.any(Number) });
    for (const other of storyline.storyline.cast) {
      if (other.id !== dying.personId) expect(other.died).toBeUndefined();
    }
    const person = await (
      await personRoute.GET(
        request('GET', `/api/v1/people/${dying.personId}`),
        ctx({ personId: dying.personId })
      )
    ).json();
    expect(person.person.died).toEqual(when);

    const texts = await (
      await textsRoute.GET(request('GET', '/api/v1/me/phone/texts'), ctx({}))
    ).json();
    const thread = texts.threads.find(
      (th: { person: { id: string } }) => th.person.id === dying.personId
    );
    expect(thread).toMatchObject({ readOnly: true, died: when });
    const whole = await (
      await textThreadRoute.GET(
        request('GET', `/api/v1/me/phone/texts/${dying.personId}`),
        ctx({ personId: dying.personId })
      )
    ).json();
    expect(whole.thread).toMatchObject({ readOnly: true, died: when });
    expect(whole.thread.messages.length).toBeGreaterThan(0);
  }, 120_000);

  it('keeps the dead the age they died at, and never quiet', async () => {
    const { sessionId, storylineId } = await startLife();
    const dying = await veryOld(storylineId);
    // They text first, so they have been met on screen.
    turnFixture((vars, n) =>
      n === 0
        ? {
            surfaceKind: 'imessage_notifications',
            clockTime: '9:14',
            notifications: [
              { senderCharacterId: shortId(dying.characterId), text: 'call me' },
            ] as never,
          }
        : {}
    );
    await playOne(sessionId);
    const { beat } = await playOne(sessionId);
    expect((await castOf(storylineId)).find((c) => c.personId === dying.personId)!.diedAtAge).toBe(
      beat.age
    );
    // Say they were 76 when they died, then let fourteen of the life's years
    // go by unseen: the living would be 90 by now, and quiet.
    await db
      .update(t.characters)
      .set({ bornAtAge: beat.age - 76 })
      .where(eq(t.characters.id, dying.characterId));
    await ageTo(sessionId, beat.age + 14);
    await db
      .insert(t.personStandings)
      .values({
        userId: accountA,
        personId: dying.personId,
        closeness: 60,
        trust: 50,
        tension: 10,
        lifeFaded: 30,
      })
      .onConflictDoUpdate({ target: t.personStandings.personId, set: { lifeFaded: 30 } });

    const person = await (
      await personRoute.GET(
        request('GET', `/api/v1/people/${dying.personId}`),
        ctx({ personId: dying.personId })
      )
    ).json();
    expect(person.person).toMatchObject({ age: 76, died: expect.any(Object) });
    expect(person.person).not.toHaveProperty('quiet');
    const storyline = await (
      await storylineRoute.GET(
        request('GET', `/api/v1/storylines/${storylineId}`),
        ctx({ storylineId })
      )
    ).json();
    const member = storyline.storyline.cast.find((c: { id: string }) => c.id === dying.personId);
    expect(member).toMatchObject({ age: 76 });
    expect(member).not.toHaveProperty('quiet');
  }, 120_000);

  it('never lets the dead send, be involved, or fade, and never takes two in a stage or the last', async () => {
    const { sessionId, storylineId } = await startLife();
    const first = await veryOld(storylineId, 0);
    const second = await veryOld(storylineId, 1);
    await playOne(sessionId);
    await playOne(sessionId);
    // One death, not two, in a stage this early; the oldest first.
    const dead = (await castOf(storylineId)).filter((c) => c.diedAtAge !== null);
    expect(dead).toHaveLength(1);
    const gone = dead[0];
    expect([first.characterId, second.characterId]).toContain(gone.characterId);

    // A writer that has the dead text, and marks a choice as involving them.
    turnFixture(() => ({
      surfaceKind: 'imessage_notifications',
      clockTime: '9:14',
      notifications: [
        { senderCharacterId: shortId(gone.characterId), text: 'still here' },
      ] as never,
      choices: [
        option('say yes', { risk: 'risky', involvesCharacterId: shortId(gone.characterId) }),
        option('say no', { risk: 'safe' }),
      ],
    }));
    const { beat } = await playOne(sessionId);
    const surfaces = await db
      .select()
      .from(t.turnSurfaces)
      .where(eq(t.turnSurfaces.turnId, beat.id));
    expect(JSON.stringify(surfaces.map((s) => s.payload))).not.toContain(gone.personId);
    const choices = await db.select().from(t.turnChoices).where(eq(t.turnChoices.turnId, beat.id));
    for (const choice of choices) {
      expect((choice.stakes as { involves: string | null }).involves).not.toBe(gone.characterId);
    }
    turnFixture();
    // No more in this stage, however many situations.
    for (let i = 0; i < 4; i++) await playOne(sessionId);
    expect((await castOf(storylineId)).filter((c) => c.diedAtAge !== null)).toHaveLength(1);

    // Years pass: the living fade, and the dead stay as close as they were,
    // however close that was and however long ago they were last seen.
    const row = await sessionRow(sessionId);
    await db
      .insert(t.personStandings)
      .values({
        userId: accountA,
        personId: gone.personId,
        closeness: 95,
        trust: 50,
        tension: 10,
        lifeSeenOn: row.lifeStartedOn!,
        lifeFaded: 0,
      })
      .onConflictDoUpdate({
        target: t.personStandings.personId,
        set: { closeness: 95, lifeSeenOn: row.lifeStartedOn!, lifeFaded: 0 },
      });
    const lastTurn = (await turnsOf(sessionId)).at(-1)!;
    await fadeLifePeople({
      userId: accountA,
      storylineId,
      startedOn: row.lifeStartedOn!,
      date: `${Number(row.lifeStartedOn!.slice(0, 4)) + 30}${row.lifeStartedOn!.slice(4)}`,
      turnId: lastTurn.id,
    });
    const faded = await db
      .select({ personId: t.personStandingChanges.personId })
      .from(t.personStandingChanges)
      .where(
        and(
          eq(t.personStandingChanges.userId, accountA),
          eq(t.personStandingChanges.source, 'drift')
        )
      );
    expect(faded.length).toBeGreaterThan(0);
    expect(faded.map((change) => change.personId)).not.toContain(gone.personId);
    const [kept] = await db
      .select({ closeness: t.personStandings.closeness })
      .from(t.personStandings)
      .where(eq(t.personStandings.personId, gone.personId));
    expect(kept.closeness).toBe(95);
  }, 120_000);

  it("never shares a beat with a turning point (the forced 16th too), a stage's opening beat, or the twist coming out", async () => {
    const { sessionId, storylineId } = await startLife();
    // A writer that never lands the turning point, and says the twist is out
    // whenever it is allowed to.
    turnFixture((vars) => ({
      endsStage: false,
      stageHook: null,
      sinceAmount: 1,
      sinceUnit: 'days',
      revealsTwist: vars.decision.mayReveal === true,
    }));
    // Eleven situations with nobody old enough to die.
    await db
      .update(t.characters)
      .set({ bornAtAge: 0 })
      .where(
        inArray(
          t.characters.id,
          (await castOf(storylineId)).map((c) => c.characterId)
        )
      );
    // Keep the twist in until the stage is over, so the reveal is still to come.
    for (let i = 0; i < TURNING_POINT_FROM - 1; i++) await playOne(sessionId);
    if ((await sessionRow(sessionId)).twistRevealedAt !== null) {
      await db
        .update(t.storylineSessions)
        .set({ twistRevealedAt: null })
        .where(eq(t.storylineSessions.id, sessionId));
    }
    // Now someone is certain to die in the first situation that may hold it.
    const dying = await veryOld(storylineId);
    const diedOnBeat = async () =>
      (await turnsOf(sessionId)).findIndex((r) => readMarks(r.lifeMarks).died !== undefined) + 1;

    // The 12th to the 15th, where the turning point may land, and the forced 16th.
    for (let n = TURNING_POINT_FROM; n <= TURNING_POINT_BY; n++) {
      getFakeGenerator().calls.length = 0;
      await playOne(sessionId);
      expect(turnCalls().at(-1)!.prompt).not.toContain(`In this situation ${dying.name}`);
      expect(await diedOnBeat()).toBe(0);
    }
    expect((await sessionRow(sessionId)).stage).toBe(1);
    // The next stage's opening beat.
    getFakeGenerator().calls.length = 0;
    const opening = await playOne(sessionId);
    expect((await sessionRow(sessionId)).stage).toBe(2);
    expect(turnCalls().at(-1)!.prompt).not.toContain(`In this situation ${dying.name}`);
    expect(await diedOnBeat()).toBe(0);
    expect(opening.told!.result!.died).toBeUndefined();

    // The first plain situation after it: now.
    await db
      .update(t.storylineSessions)
      .set({ twistRevealedAt: null })
      .where(eq(t.storylineSessions.id, sessionId));
    getFakeGenerator().calls.length = 0;
    const death = await playOne(sessionId);
    const prompt = turnCalls().at(-1)!.prompt;
    expect(prompt).toContain(`In this situation ${dying.name}`);
    expect(await diedOnBeat()).toBe(TURNING_POINT_BY + 2);
    expect(death.told!.result!.died).toHaveLength(1);
    // And the twist may not come out on it: the writer wasn't offered it, and
    // its own mark counted for nothing.
    expect((turnCalls().at(-1)!.vars as LifeTurnVars).decision.mayReveal).toBe(false);
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
  }, 240_000);

  it('never takes the whole cast: the last one living is left', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    // Everyone certain to die, and all but one already dead.
    await db
      .update(t.characters)
      .set({ bornAtAge: -95, lifeKind: 'other' })
      .where(
        inArray(
          t.characters.id,
          cast.map((c) => c.characterId)
        )
      );
    await db
      .update(t.characters)
      .set({ diedAtAge: 16, diedOn: (await sessionRow(sessionId)).lifeStartedOn })
      .where(
        inArray(
          t.characters.id,
          cast.slice(1).map((c) => c.characterId)
        )
      );
    await ageTo(sessionId, 50);
    for (let i = 0; i < 4; i++) await playOne(sessionId);
    const left = (await castOf(storylineId)).filter((c) => c.diedAtAge === null);
    expect(left.map((c) => c.characterId)).toEqual([cast[0].characterId]);
  }, 120_000);

  it("never happens in a guest's life", async () => {
    const guest = await newGuest();
    const { sessionId, storylineId } = await startLife({ token: guest.token });
    await veryOld(storylineId);
    for (let i = 0; i < GUEST_BEAT_LIMIT; i++) await playOne(sessionId, 1, { token: guest.token });
    expect((await castOf(storylineId)).every((c) => c.diedAtAge === null)).toBe(true);
    expect(only('life_cast_died')).toHaveLength(0);
  }, 120_000);
});

describe('the end of a life, of old age', () => {
  it('rolls the age once, keeps it to itself, and ends on a last situation', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 65);
    const bodies: string[] = [];
    const first = await playOne(sessionId);
    bodies.push(JSON.stringify(first));
    const finalAge = (await sessionRow(sessionId)).lifeFinalAge!;
    expect(finalAge).toBeGreaterThanOrEqual(FINAL_AGE_MIN);
    expect(finalAge).toBeLessThanOrEqual(FINAL_AGE_MAX);

    const played = [first, ...(await playUntil(sessionId, () => false, 30))];
    // Rolled once: the same age all the way.
    expect((await sessionRow(sessionId)).lifeFinalAge).toBe(finalAge);
    const end = played.at(-1)!;
    // The last situation is marked, at the age rolled, and nothing before it is.
    expect(end.beat.last).toBe(true);
    expect(end.beat.age).toBe(finalAge);
    expect(played.slice(0, -1).every((p) => p.beat.last === undefined)).toBe(true);
    expect(played.every((p) => p.beat.endsStage === undefined)).toBe(true);
    expect(turnCalls().at(-1)!.prompt).toMatch(/This is the last situation of the life/);
    // Never mid-choice: it ended with the answer, which carries its outcome.
    expect(end.told!.result!.ended).toEqual({ reason: 'old_age' });
    expect(end.told!.lifeEnd).toMatchObject({
      reason: 'old_age',
      age: finalAge,
      stage: { number: 6 },
    });
    for (const cells of Object.values(end.told!.lifeEnd!.bars)) {
      expect(cells).toBeGreaterThanOrEqual(0);
      expect(cells).toBeLessThanOrEqual(10);
    }

    // The session has ended on that beat; asking again is free and the same.
    const row = await sessionRow(sessionId);
    expect(row.endedAt).not.toBeNull();
    const again = await turn(sessionId);
    expect(again.status).toBe(200);
    const { turn: ending } = await again.json();
    expect(ending).toMatchObject({ id: end.beat.id, isEnding: true });
    const refused = await answer(sessionId, end.beat.id, end.beat.choices[0].id);
    expect(refused.status).toBe(409);
    expect((await turnsOf(sessionId)).filter((r) => r.isEnding)).toHaveLength(1);

    // Its page is written after the response, by the life's own writer.
    await settleAfterWork();
    expect(endingCalls()).toHaveLength(1);
    expect(storyEndingCalls().filter((c) => c.promptName !== 'life.ending')).toHaveLength(0);
    const read = await session(sessionId);
    bodies.push(JSON.stringify(read), JSON.stringify(played));
    expect(read.state).toBe('ended');
    expect(read.endingStatus).toBe('ready');
    expect(read.next).toBeNull();
    expect(read.nextStatus).toBe('none');
    const sheet = await sheetOf(storylineId);
    expect(read.lifeEnding).toMatchObject({
      title: expect.any(String),
      summary: expect.any(String),
      ambition: { label: sheet.ambition.label, met: expect.any(Boolean), line: expect.any(String) },
      reason: 'old_age',
      cause: `in your sleep, at ${finalAge}`,
      age: finalAge,
      stage: { number: 6 },
      twist: { tease: sheet.twist.tease, revealed: expect.any(Boolean) },
      share: {
        name: sheet.name,
        age: finalAge,
        hometown: { city: sheet.hometown.city, state: sheet.hometown.state },
        ambitionMet: read.lifeEnding.ambition.met,
        line: 'you lived it your way.',
      },
    });
    expect(read.lifeEnding.summary.split(/(?<=[.!?])\s+/)).toHaveLength(3);
    expect(read.lifeEnding.keyChoices.length).toBeGreaterThan(0);
    expect(read.lifeEnding.keyChoices.length).toBeLessThanOrEqual(3);
    for (const choice of read.lifeEnding.keyChoices) {
      expect(choice).toEqual({
        label: expect.any(String),
        line: expect.any(String),
        age: expect.any(Number),
      });
    }
    // Who was closest is someone of this life.
    const cast = await castOf(storylineId);
    expect(cast.map((c) => c.personId)).toContain(read.lifeEnding.closest.person.id);
    expect(read.lifeEnding.share.bars).toEqual(read.lifeEnd.bars);
    // The age it would end at was never sent, in any body, under any name.
    for (const body of bodies) expect(body).not.toMatch(/finalAge|life_final_age|lifeFinalAge/);
    // Nor the twist itself.
    expect(JSON.stringify(read.lifeEnding)).not.toContain(sheet.twist.text);

    expect(props('life_ended')).toEqual([
      { reason: 'old_age', age: finalAge, stage: 6, situations: (await turnsOf(sessionId)).length },
    ]);
    expect(props('life_ending_written')).toEqual([
      { reason: 'old_age', age: finalAge, stage: 6, ambition_met: read.lifeEnding.ambition.met },
    ]);
    // `/world` still names the finished life, as ended, until the next starts.
    expect((await world()).current).toMatchObject({ sessionId, life: { ended: true } });
  }, 180_000);

  it("is forced at the last stage's 16th situation, with the clock taken to the age rolled", async () => {
    const { sessionId } = await startLife();
    await ageTo(sessionId, 65);
    // A writer that lets no time pass at all.
    turnFixture(() => ({ sinceAmount: 0, sinceUnit: 'days' }));
    const played = await playUntil(sessionId, () => false, 30);
    expect(played).toHaveLength(TURNING_POINT_BY);
    const finalAge = (await sessionRow(sessionId)).lifeFinalAge!;
    expect(played.at(-1)!.beat).toMatchObject({ last: true, age: finalAge });
    expect(played.at(-1)!.told!.lifeEnd!.reason).toBe('old_age');
  }, 180_000);

  it('is ended by finishLifeIfDue only once the last outcome has been given up on, with the bars as they stand, and once', async () => {
    // Nothing that isn't a life's session.
    expect(await lifePlay.finishLifeIfDue(accountA, randomUUID())).toBe(false);
    const { sessionId } = await startLife();
    // Mid-life: an answered beat that isn't the last.
    await playOne(sessionId);
    expect(await lifePlay.finishLifeIfDue(accountA, sessionId)).toBe(false);
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 78 })
      .where(eq(t.storylineSessions.id, sessionId));
    await ageTo(sessionId, 78);
    const { turn: beat } = await (await turn(sessionId)).json();
    expect(beat.last).toBe(true);
    // The last situation, still open.
    expect(await lifePlay.finishLifeIfDue(accountA, sessionId)).toBe(false);
    // Answered, its outcome failing but not yet given up on.
    getFakeGenerator().register(lifeConsequencePrompt, () => {
      throw new Error('no');
    });
    const told = await (await answer(sessionId, beat.id, beat.choices[0].id)).json();
    expect(told.result).toBeNull();
    await settleAfterWork();
    expect(await lifePlay.finishLifeIfDue(accountA, sessionId)).toBe(false);
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
    expect(props('life_ended')).toEqual([]);

    // Given up on: the life ends, of old age, where the bars stand.
    await db
      .update(t.storyTurns)
      .set({ consequencesAbandonedAt: new Date() })
      .where(eq(t.storyTurns.id, beat.id));
    const [bars] = await db
      .select({
        happiness: t.playerLife.happiness,
        health: t.playerLife.health,
        money: t.playerLife.money,
        reputation: t.playerLife.reputation,
      })
      .from(t.playerLife)
      .where(eq(t.playerLife.userId, accountA));
    expect(await lifePlay.finishLifeIfDue(accountA, sessionId)).toBe(true);
    const row = await sessionRow(sessionId);
    expect(row.endedAt).not.toBeNull();
    expect(readLifeEnd(row.lifeEnd)).toMatchObject({ reason: 'old_age', age: 78, stage: 6, bars });
    expect((await turnsOf(sessionId)).at(-1)).toMatchObject({ id: beat.id, isEnding: true });
    expect(props('life_ended')).toMatchObject([{ reason: 'old_age', age: 78, stage: 6 }]);
    // Asked again: already ended, and nothing is counted twice.
    expect(await lifePlay.finishLifeIfDue(accountA, sessionId)).toBe(true);
    expect(props('life_ended')).toHaveLength(1);
    // Never someone else's.
    expect(await lifePlay.finishLifeIfDue(randomUUID(), sessionId)).toBe(false);
  }, 180_000);

  it('still ends when the last outcome could not be written', async () => {
    const { sessionId } = await startLife();
    await ageTo(sessionId, 65);
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 78 })
      .where(eq(t.storylineSessions.id, sessionId));
    await ageTo(sessionId, 78);
    const res = await turn(sessionId);
    const { turn: beat } = await res.json();
    expect(beat.last).toBe(true);
    // The outcome writer fails for good.
    getFakeGenerator().register(lifeConsequencePrompt, () => {
      throw new Error('no');
    });
    const told = await (await answer(sessionId, beat.id, beat.choices[0].id)).json();
    expect(told.result).toBeNull();
    // Each ask tries again, until its attempts are used up and it is given up on.
    let ended = false;
    for (let i = 0; i < 12 && !ended; i++) {
      const next = await turn(sessionId);
      if (next.status === 200) {
        const body = await next.json();
        ended = body.turn.isEnding === true;
        expect(body.turn.id).toBe(beat.id);
      }
    }
    expect(ended).toBe(true);
    expect((await sessionRow(sessionId)).endedAt).not.toBeNull();
    expect((await session(sessionId)).lifeEnd).toMatchObject({ reason: 'old_age', age: 78 });
    expect(await turnsOf(sessionId)).toHaveLength(1);
  }, 180_000);
});

describe('a life that ends early', () => {
  /** Sets the stage: an adult with one disaster already behind them. */
  async function adultWithADisaster(options?: Options) {
    const { sessionId, storylineId } = await startLife(options);
    await ageTo(sessionId, 30);
    // Nobody in the cast is old enough to die: a death due takes the
    // situation, and a death is never also a fatal disaster. The dealt cast's
    // ages are random, so a parent past 50 made this fail now and then.
    await db
      .update(t.characters)
      .set({ bornAtAge: 0 })
      .where(eq(t.characters.storylineId, storylineId));
    // Every disaster the rules allow to be fatal is. The writer says nothing
    // about it: it has no say.
    lifePlay.lifeEndOdds.fatal = 1;
    outcomeFixture(() => ({ line: 'you never made it home.' }));
    return { sessionId, storylineId };
  }

  /** The beats the server decided were fatal. */
  const fatalBeats = async (sessionId: string) =>
    (await turnsOf(sessionId)).filter((row) => readMarks(row.lifeMarks).fatal).map((row) => row.id);

  it('by a risky choice that rolls a disaster, when the server decides it is fatal: the writer is told, and has no say', async () => {
    const { sessionId } = await adultWithADisaster();
    // The first disaster of a life is never fatal.
    const first = await playRolled(sessionId, 'disaster');
    expect(first.told.result!.ended).toBeUndefined();
    expect(first.told.lifeEnd).toBeUndefined();
    expect(outcomeCalls().at(-1)!.prompt).toContain('This is not fatal');
    expect((await sessionRow(sessionId)).endedAt).toBeNull();

    // Anything but a disaster is never fatal.
    for (const tier of ['great', 'fine', 'bad']) {
      const other = await playRolled(sessionId, tier);
      expect(other.told.result!.ended).toBeUndefined();
      expect(outcomeCalls().at(-1)!.prompt).toContain('This is not fatal');
    }

    // The second disaster is: the server decided, the writer was told, and
    // the life ends without the writer marking anything.
    getFakeGenerator().calls.length = 0;
    const second = await playRolled(sessionId, 'disaster');
    expect(outcomeCalls()).toHaveLength(1);
    expect(outcomeCalls()[0].prompt).toContain('This is fatal');
    expect(outcomeCalls()[0].prompt).not.toContain('This is not fatal');
    expect(second.told.result).toMatchObject({ tier: 'bad', ended: { reason: 'accident' } });
    expect(second.told.lifeEnd).toMatchObject({
      reason: 'accident',
      age: second.beat.age,
      stage: { number: 3 },
    });
    const row = await sessionRow(sessionId);
    expect(row.endedAt).not.toBeNull();
    expect((await turnsOf(sessionId)).at(-1)).toMatchObject({ id: second.beat.id, isEnding: true });
    expect(props('life_ended')).toMatchObject([
      { reason: 'accident', age: second.beat.age, stage: 3 },
    ]);
    // The decision is kept on the beat it was made for, and on no other.
    expect(await fatalBeats(sessionId)).toEqual([second.beat.id]);

    // Like an ended story: the ending turn, free, and no more answers.
    const again = await (await turn(sessionId)).json();
    expect(again.turn).toMatchObject({ id: second.beat.id, isEnding: true });
    await settleAfterWork();
    const read = await session(sessionId);
    expect(read.lifeEnding).toMatchObject({ reason: 'accident', age: second.beat.age });
    expect(read.lifeEnd.reason).toBe('accident');
  }, 180_000);

  it('never when the server decides it is not, whatever the writer says: nothing is written again', async () => {
    const { sessionId } = await adultWithADisaster();
    lifePlay.lifeEndOdds.fatal = 0;
    // A writer that still marks it fatal, as one could before the server decided.
    outcomeFixture(() => ({ fatal: true }) as never);
    await playRolled(sessionId, 'disaster');
    getFakeGenerator().calls.length = 0;
    const second = await playRolled(sessionId, 'disaster');
    expect(outcomeCalls()).toHaveLength(1);
    expect(outcomeCalls()[0].prompt).toContain('This is not fatal');
    expect(second.told.result!.ended).toBeUndefined();
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
    const stored = readOutcome((await turnsOf(sessionId)).at(-1)!.outcome);
    expect(stored).toMatchObject({ ended: null, tier: 'disaster' });
    expect(await fatalBeats(sessionId)).toEqual([]);
  }, 180_000);

  it('never by a reply the player typed, though it is rolled as risky and rolls a disaster', async () => {
    const { sessionId } = await adultWithADisaster();
    await playRolled(sessionId, 'disaster');
    // A beat of texts, so there is something to type back to.
    turnFixture((vars) => ({
      surfaceKind: 'imessage_notifications',
      clockTime: '9:41',
      notifications: [{ senderCharacterId: shortId(vars.cast[0].characterId), text: 'well?' }],
      choices: [
        option('say yes', { reply: 'ok', risk: 'risky' }),
        option('say no', { reply: 'no', risk: 'safe' }),
      ],
    }));
    const { turn: beat } = await (await nextBeat(sessionId)).json();
    expect(beat.typable).not.toBeNull();
    // A seed whose roll is no long shot and lands at the very top of the
    // odds, where the disaster is, whatever the tilt.
    let seed = 1;
    for (; ; seed++) {
      const rng = createRng(seed);
      if (rng.next() >= 0.04 && rng.next() > 0.995) break;
    }
    nextSeed.value = seed;
    getFakeGenerator().calls.length = 0;
    const res = await answerRoute.POST(
      request('POST', `/api/v1/sessions/${sessionId}/answer`, {
        body: { turnId: beat.id, text: 'i floor it and close my eyes' },
      }),
      ctx({ sessionId })
    );
    expect(res.status).toBe(200);
    const told = (await res.json()) as Told;
    // It was rolled as the fatal rule reads a risky disaster…
    const [typed] = await db
      .select({ roll: t.turnChoices.roll })
      .from(t.turnChoices)
      .where(and(eq(t.turnChoices.turnId, beat.id), eq(t.turnChoices.typed, true)));
    expect(readRoll(typed.roll)).toMatchObject({ risk: 'risky', tier: 'disaster', seed });
    // …and is not fatal: their own words never end the life.
    expect(told.result).toMatchObject({ tier: 'bad' });
    expect(told.result!.ended).toBeUndefined();
    expect(told.lifeEnd).toBeUndefined();
    expect(outcomeCalls().at(-1)!.prompt).toContain('This is not fatal');
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
    expect(await fatalBeats(sessionId)).toEqual([]);

    // The same roll on the choice offered would have been.
    nextSeed.value = null;
    const offered = await playRolled(sessionId, 'disaster');
    expect(offered.told.result!.ended).toEqual({ reason: 'accident' });
  }, 180_000);

  it('never by a choice that was not risky', async () => {
    const { sessionId } = await adultWithADisaster();
    await playRolled(sessionId, 'disaster');
    const res = await nextBeat(sessionId);
    const { turn: beat } = await res.json();
    // The safe choice, rolled a disaster all the same.
    await rollsAs(beat.choices[1].id, 'disaster', 'safe');
    const told = await (await answer(sessionId, beat.id, beat.choices[1].id)).json();
    expect(outcomeCalls().at(-1)!.prompt).toContain('This is not fatal');
    expect(told.result.ended).toBeUndefined();
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
  }, 180_000);

  it('never before 18', async () => {
    const { sessionId } = await startLife();
    lifePlay.lifeEndOdds.fatal = 1;
    outcomeFixture(() => ({}));
    for (let i = 0; i < 4; i++) {
      const played = await playRolled(sessionId, 'disaster');
      expect(played.beat.age).toBeLessThan(18);
      expect(played.told.result!.ended).toBeUndefined();
      expect(outcomeCalls().at(-1)!.prompt).toContain('This is not fatal');
    }
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
  }, 180_000);

  it('never for a guest, by either cause', async () => {
    const guest = await newGuest();
    const as = { token: guest.token };
    const { sessionId } = await adultWithADisaster(as);
    await db.update(t.playerLife).set({ health: 0 }).where(eq(t.playerLife.userId, guest.id));
    for (let i = 0; i < GUEST_BEAT_LIMIT; i++) {
      const played = await playRolled(sessionId, 'disaster', as);
      expect(played.told.result?.ended).toBeUndefined();
      expect(outcomeCalls().at(-1)!.prompt).toContain('This is not fatal');
    }
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
    // And the wall is where it was.
    const wall = await turn(sessionId, as);
    expect(wall.status).toBe(403);
    expect((await wall.json()).error.code).toBe('SIGNUP_REQUIRED');
    // A guest's life, as the service decides it, with health run out twice running.
    const rows = await turnsOf(sessionId);
    await db
      .update(t.storyTurns)
      .set({ lifeMarks: { healthRun: 2 }, consequenceTurnId: null })
      .where(eq(t.storyTurns.id, rows.at(-1)!.id));
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
  }, 180_000);

  it('when health is at zero for a second crisis in a row, and not for the first', async () => {
    const { sessionId } = await startLife();
    await ageTo(sessionId, 40);
    // Outcomes that never touch health, so it stays where it is put.
    outcomeFixture();
    await playOne(sessionId);
    await db.update(t.playerLife).set({ health: 0 }).where(eq(t.playerLife.userId, accountA));

    // The first health crisis: answered with health still empty, the life goes on.
    const first = await playOne(sessionId);
    expect(turnCalls().at(-1)!.prompt).toMatch(/health has run out/);
    expect(first.told!.result!.ended).toBeUndefined();
    expect(readMarks((await turnsOf(sessionId)).at(-1)!.lifeMarks).healthRun).toBe(1);

    // Still empty two situations later: the second crisis in a row, with one
    // ordinary situation between them (a chance to recover, not taken).
    getFakeGenerator().calls.length = 0;
    const between = await playUntil(
      sessionId,
      (p) => p.told?.result?.ended !== undefined,
      HEALTH_CRISIS_AGAIN_AFTER + 4
    );
    expect(HEALTH_CRISIS_AGAIN_AFTER).toBe(2);
    expect(between).toHaveLength(HEALTH_CRISIS_AGAIN_AFTER);
    expect(turnCalls().map((call) => /health has run out/.test(call.prompt))).toEqual([
      false,
      true,
    ]);
    expect(
      (await turnsOf(sessionId)).slice(-3).map((r) => readMarks(r.lifeMarks).healthRun)
    ).toEqual([1, undefined, 2]);
    const last = between.at(-1)!;
    expect(outcomeCalls().at(-1)!.prompt).toMatch(/health has run out twice running/);
    expect(last.told!.result!.ended).toEqual({ reason: 'health' });
    expect(last.told!.lifeEnd).toMatchObject({ reason: 'health', bars: { health: 0 } });
    expect(props('life_ended')).toMatchObject([{ reason: 'health' }]);
    await settleAfterWork();
    expect((await session(sessionId)).lifeEnding.reason).toBe('health');
  }, 180_000);

  it('not when health came back between the two, or comes back with the second outcome', async () => {
    const { sessionId } = await startLife();
    await ageTo(sessionId, 40);
    await playOne(sessionId);
    await db.update(t.playerLife).set({ health: 0 }).where(eq(t.playerLife.userId, accountA));
    await playOne(sessionId);
    // It recovers, then empties again: that crisis is a first one again.
    await db.update(t.playerLife).set({ health: 60 }).where(eq(t.playerLife.userId, accountA));
    await playOne(sessionId);
    await db.update(t.playerLife).set({ health: 0 }).where(eq(t.playerLife.userId, accountA));
    await playOne(sessionId);
    expect(readMarks((await turnsOf(sessionId)).at(-1)!.lifeMarks).healthRun).toBe(1);
    expect((await sessionRow(sessionId)).endedAt).toBeNull();

    // The second in a row, but its outcome raises health: they come through.
    for (let i = 0; i < HEALTH_CRISIS_AGAIN_AFTER - 1; i++) await playOne(sessionId);
    outcomeFixture(() => ({
      healthStep: 5,
      healthReason: 'rest',
      happinessStep: null,
      happinessReason: null,
    }));
    const res = await nextBeat(sessionId);
    const { turn: beat } = await res.json();
    expect(readMarks((await turnsOf(sessionId)).at(-1)!.lifeMarks).healthRun).toBe(2);
    await rollsAs(beat.choices[0].id, 'great');
    const told = await (await answer(sessionId, beat.id, beat.choices[0].id)).json();
    expect(told.result.ended).toBeUndefined();
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
  }, 180_000);

  it('not before 18, however long health has been empty: its crisis comes back like any bar’s', async () => {
    const { sessionId } = await startLife();
    turnFixture(() => ({ sinceAmount: 1, sinceUnit: 'days' }));
    await playOne(sessionId);
    await db.update(t.playerLife).set({ health: 0 }).where(eq(t.playerLife.userId, accountA));
    for (let i = 0; i < CRISIS_AGAIN_AFTER + 1; i++) {
      const played = await playOne(sessionId);
      expect(played.beat.age).toBeLessThan(18);
      expect(played.told!.result!.ended).toBeUndefined();
    }
    // Under 18, health's crisis is said again six situations on, not two.
    expect(
      (await turnsOf(sessionId)).slice(1).map((r) => readMarks(r.lifeMarks).healthRun ?? 0)
    ).toEqual([1, 0, 0, 0, 0, 0, 2]);
    expect((await sessionRow(sessionId)).endedAt).toBeNull();
  }, 180_000);

  it('counts afresh at 18: a crisis from before 18 is not the first of two', async () => {
    const { sessionId } = await startLife();
    outcomeFixture();
    turnFixture(() => ({ sinceAmount: 1, sinceUnit: 'days' }));
    await playOne(sessionId);
    await db.update(t.playerLife).set({ health: 0 }).where(eq(t.playerLife.userId, accountA));
    // A health crisis at 17, answered with health still empty.
    const at17 = await playOne(sessionId);
    expect(at17.beat.age).toBeLessThan(18);
    expect(readMarks((await turnsOf(sessionId)).at(-1)!.lifeMarks).healthRun).toBe(1);

    // The first situation at 18 is a first crisis, not a second: the life goes on.
    await ageTo(sessionId, 18, 1);
    getFakeGenerator().calls.length = 0;
    const at18 = await playOne(sessionId);
    expect(at18.beat.age).toBeGreaterThanOrEqual(18);
    expect(turnCalls().at(-1)!.prompt).toMatch(/health has run out/);
    expect(readMarks((await turnsOf(sessionId)).at(-1)!.lifeMarks).healthRun).toBe(1);
    expect(at18.told!.result!.ended).toBeUndefined();

    // Two situations on, still empty: the second in a row, which ends it.
    const after = await playUntil(
      sessionId,
      (p) => p.told?.result?.ended !== undefined,
      HEALTH_CRISIS_AGAIN_AFTER + 4
    );
    expect(after).toHaveLength(HEALTH_CRISIS_AGAIN_AFTER);
    expect(after.at(-1)!.told!.result!.ended).toEqual({ reason: 'health' });
  }, 180_000);
});

describe("a finished life's page", () => {
  /** A life ended of old age at 78, on its first situation of that age. */
  async function endedLife(options?: Options) {
    const { sessionId, storylineId } = await startLife(options);
    await playOne(sessionId, 1, options);
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 78 })
      .where(eq(t.storylineSessions.id, sessionId));
    await ageTo(sessionId, 78);
    const end = await playOne(sessionId, 1, options);
    expect(end.told!.lifeEnd).toMatchObject({ reason: 'old_age', age: 78 });
    return { sessionId, storylineId };
  }

  it('is written again when it says the twist, which never came out', async () => {
    // A life cut short at 18, before its twist had to come out.
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 18);
    lifePlay.lifeEndOdds.fatal = 1;
    outcomeFixture(() => ({ line: 'you never made it home.' }));
    await playRolled(sessionId, 'disaster');
    const end = await playRolled(sessionId, 'disaster');
    expect(end.told.lifeEnd).toMatchObject({ reason: 'accident' });
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
    const sheet = await sheetOf(storylineId);
    // Take back the page the fixture wrote, and write it with a leak first.
    await settleAfterWork();
    await db
      .update(t.storylineSessions)
      .set({ ending: null, lifeEnding: null, endingAttempts: 0, endingAttemptedAt: null })
      .where(eq(t.storylineSessions.id, sessionId));
    getFakeGenerator().calls.length = 0;
    let n = 0;
    getFakeGenerator().register(lifeEndingPrompt, ({ vars }) => ({
      title: 'a life',
      summary:
        n++ === 0
          ? `${twistLeak(sheet)} You lived. It ended.`
          : 'You were born. You lived. It ended.',
      ambitionMet: false,
      ambitionLine: 'you never got there.',
      keyChoices: [1],
      cause: `in your sleep, at ${vars.age}`,
      line: 'you lived.',
    }));
    await endingService.writeEnding(accountA, sessionId);
    expect(endingCalls()).toHaveLength(2);
    expect(endingCalls()[1].prompt).toMatch(/gave away the twist/);
    const read = await session(sessionId);
    expect(leaksTwist(twistPlayTells(sheet), [JSON.stringify(read.lifeEnding)])).toBe(false);
    expect(read.lifeEnding.twist).toEqual({ tease: sheet.twist.tease, revealed: false });
    // The writer was told it never came out.
    expect(endingCalls()[0].prompt).toMatch(/which never came out/);
  }, 120_000);

  it("has a status while it is owed, tries again on a read, and gives up as a story's does", async () => {
    const { sessionId } = await startLife();
    await playOne(sessionId);
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 78 })
      .where(eq(t.storylineSessions.id, sessionId));
    await ageTo(sessionId, 78);
    getFakeGenerator().register(lifeEndingPrompt, () => {
      throw new Error('no');
    });
    await playOne(sessionId);
    await settleAfterWork();
    let read = await session(sessionId);
    expect(read.lifeEnding).toBeNull();
    expect(read.lifeEnd).toMatchObject({ reason: 'old_age', age: 78 });
    expect(read.ending).toBeNull();
    // Under the lease it is being written; past it, each read tries again.
    expect(read.endingStatus).toBe('writing');
    for (let i = 0; i < endingService.ENDING_MAX_ATTEMPTS + 1; i++) {
      await db
        .update(t.storylineSessions)
        .set({ endingAttemptedAt: new Date(Date.now() - 10 * 60_000) })
        .where(eq(t.storylineSessions.id, sessionId));
      read = await session(sessionId);
      await settleAfterWork();
    }
    expect((await sessionRow(sessionId)).endingAttempts).toBe(endingService.ENDING_MAX_ATTEMPTS);
    await db
      .update(t.storylineSessions)
      .set({ endingAttemptedAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(t.storylineSessions.id, sessionId));
    read = await session(sessionId);
    expect(read.endingStatus).toBe('unavailable');
    expect(read.lifeEnd).toMatchObject({ reason: 'old_age' });
    // The story ending's writer never ran on it.
    expect(storyEndingCalls().filter((c) => c.promptName !== 'life.ending')).toHaveLength(0);
  }, 120_000);

  it('is not there for an app that does not play lives', async () => {
    const { sessionId } = await endedLife();
    const res = await sessionRoute.GET(
      request('GET', `/api/v1/sessions/${sessionId}`, { build: UNDER_GATE }),
      ctx({ sessionId })
    );
    expect(res.status).toBe(404);
    expect((await pastLife(sessionId, { build: UNDER_GATE })).status).toBe(404);
    const life = await meLife({ build: UNDER_GATE });
    expect(life.pastLives).toBeUndefined();
    expect((await world({ build: UNDER_GATE })).current).toBeNull();
  }, 120_000);
});

describe('past lives and the next deal', () => {
  async function liveAndDie() {
    const { sessionId, storylineId } = await startLife();
    await playOne(sessionId);
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 80 })
      .where(eq(t.storylineSessions.id, sessionId));
    await ageTo(sessionId, 80);
    const end = await playOne(sessionId);
    expect(end.told!.lifeEnd!.reason).toBe('old_age');
    await settleAfterWork();
    return { sessionId, storylineId };
  }

  it('deals again straight after an ending, with two re-rolls, free, never the same hometown or twist', async () => {
    // A life can't be left for another while it is going.
    const going = await startLife();
    expect((await deal()).status).toBe(409);
    await db.delete(t.storylineSessions).where(eq(t.storylineSessions.id, going.sessionId));
    await db.delete(t.storylines).where(eq(t.storylines.id, going.storylineId));

    let last = await liveAndDie();
    for (let life = 0; life < 6; life++) {
      const before = await sheetOf(last.storylineId);
      const dealt = await deal();
      expect(dealt.status).toBe(201);
      let { deal: open } = await dealt.json();
      expect(open.rerollsLeft).toBe(2);
      const seen = [open];
      for (let i = 0; i < 2; i++) {
        const rerolled = await rerollRoute.POST(
          request('POST', '/api/v1/life/deal/reroll', {
            body: { dealId: open.id, rerollsLeft: open.rerollsLeft },
          }),
          ctx({})
        );
        expect(rerolled.status).toBe(200);
        ({ deal: open } = await rerolled.json());
        seen.push(open);
      }
      expect(open.rerollsLeft).toBe(0);
      // Never the last life's hometown or twist, on the deal or a re-roll.
      const stored = lifeSheetSchema.parse(
        (await db.select().from(t.lifeDeals).where(eq(t.lifeDeals.id, open.id)))[0].sheet
      );
      expect(stored.hometown.id).not.toBe(before.hometown.id);
      expect(stored.twist.id).not.toBe(before.twist.id);
      for (const sheet of seen) {
        expect(`${sheet.sheet.hometown.city}, ${sheet.sheet.hometown.state}`).not.toBe(
          `${before.hometown.city}, ${before.hometown.state}`
        );
        expect(sheet.sheet.twist.tease).not.toBe(before.twist.tease);
      }
      // Free: dealing spends nothing.
      const started = await startRoute.POST(
        request('POST', '/api/v1/life/deal/start', {
          body: { dealId: open.id, rerollsLeft: open.rerollsLeft },
        }),
        ctx({})
      );
      expect(started.status).toBe(201);
      const { life: next } = await started.json();
      // The new life is the current one, and starts with its own bars.
      expect((await world()).current.sessionId).toBe(next.sessionId);
      expect((await world()).current.life.ended).toBeUndefined();
      await db
        .update(t.storylineSessions)
        .set({ lifeFinalAge: 80 })
        .where(eq(t.storylineSessions.id, next.sessionId));
      await playOne(next.sessionId);
      await ageTo(next.sessionId, 80);
      await playOne(next.sessionId);
      await settleAfterWork();
      last = { sessionId: next.sessionId, storylineId: next.storylineId };
    }
  }, 240_000);

  it('lists every finished life, newest first, each opening its ending, with the bars it ended on', async () => {
    expect((await meLife()).pastLives).toBeUndefined();
    const first = await liveAndDie();
    const endedBars = (await session(first.sessionId)).lifeEnd.bars;
    const second = await liveAndDie();

    const life = await meLife();
    expect(life.pastLives.map((p: { sessionId: string }) => p.sessionId)).toEqual([
      second.sessionId,
      first.sessionId,
    ]);
    const sheet = await sheetOf(first.storylineId);
    expect(life.pastLives[1]).toEqual({
      sessionId: first.sessionId,
      name: sheet.name,
      fromAge: 16,
      toAge: 80,
      reason: 'old_age',
      cause: 'in your sleep, at 80',
      line: 'you lived it your way.',
      endedAt: expect.any(String),
    });
    // No life is going: nothing is "the life they are in".
    expect(life.character).toBeUndefined();
    // And a finished life is no story on the story game's timeline.
    expect(life.life).not.toBeNull();
    expect(life.life.timeline).toEqual([]);

    // Its ending, read lightly; the bars are the ones it ended on, not the next life's.
    const res = await pastLife(first.sessionId);
    expect(res.status).toBe(200);
    const past = await res.json();
    expect(past).toMatchObject({
      sessionId: first.sessionId,
      endingStatus: 'ready',
      lifeEnd: { reason: 'old_age', age: 80, bars: endedBars },
      lifeEnding: { share: { name: sheet.name, age: 80 } },
    });
    expect(past.history).toBeUndefined();

    // Not someone else's, not a life still going, not a story.
    await makeAccount(CLERK_B);
    signInAs(CLERK_B);
    expect((await pastLife(first.sessionId)).status).toBe(404);
    const theirs = await startLife();
    expect((await pastLife(theirs.sessionId)).status).toBe(404);
    expect((await meLife()).pastLives).toBeUndefined();
  }, 240_000);

  it('goes with the account: deleted, nothing of a past life is left', async () => {
    const { sessionId, storylineId } = await liveAndDie();
    await db.delete(t.users).where(eq(t.users.id, accountA));
    expect(
      await db.select().from(t.storylineSessions).where(eq(t.storylineSessions.id, sessionId))
    ).toEqual([]);
    expect(
      await db.select().from(t.storyTurns).where(eq(t.storyTurns.sessionId, sessionId))
    ).toEqual([]);
    expect(
      await db.select().from(t.characters).where(eq(t.characters.storylineId, storylineId))
    ).toEqual([]);
  }, 120_000);
});

describe("the story game's machinery never fires on a life", () => {
  async function endedLife() {
    const { sessionId, storylineId } = await startLife();
    await playOne(sessionId);
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 80 })
      .where(eq(t.storylineSessions.id, sessionId));
    await ageTo(sessionId, 80);
    await playOne(sessionId);
    return { sessionId, storylineId };
  }

  it('the ending sweep, with the life owed its page', async () => {
    getFakeGenerator().register(lifeEndingPrompt, () => {
      throw new Error('no');
    });
    const { sessionId } = await endedLife();
    await settleAfterWork();
    // Owed, ended long ago, never attempted: exactly what the sweep looks for.
    await db
      .update(t.storylineSessions)
      .set({
        endedAt: new Date(Date.now() - 60 * 60_000),
        endingAttempts: 0,
        endingAttemptedAt: null,
      })
      .where(eq(t.storylineSessions.id, sessionId));
    expect((await endingsOwed(500)).map((o) => o.sessionId)).not.toContain(sessionId);
    getFakeGenerator().calls.length = 0;
    await sweepEndings();
    expect(getFakeGenerator().calls.filter((c) => /ending/.test(c.promptName))).toHaveLength(0);
    expect((await sessionRow(sessionId)).endingAttempts).toBe(0);
  }, 120_000);

  it('the cast sweep and backfill, and the arc sweep', async () => {
    const { sessionId, storylineId } = await endedLife();
    await settleAfterWork();
    expect((await sessionRow(sessionId)).ending).not.toBeNull();
    expect((await castsOwed(500, 'on')).map((o) => o.sessionId)).not.toContain(sessionId);
    expect((await currentCastsOwed('on')).map((o) => o.sessionId)).not.toContain(sessionId);
    const idle = await sessionReader.findIdleSessionOwners(new Date(Date.now() + 60_000));
    expect(idle.map((o) => o.storylineId)).not.toContain(storylineId);
  }, 120_000);

  it('next-story: nothing is offered after a life, and none can be started', async () => {
    const { sessionId } = await endedLife();
    await settleAfterWork();
    expect(await nextStoryFor(accountA, sessionId)).toBeNull();
    const res = await nextRoute.POST(
      request('POST', `/api/v1/sessions/${sessionId}/next`, { body: { how: 'begin_now' } }),
      ctx({ sessionId })
    );
    expect(res.status).toBe(409);
    // Nor from a life still going.
    await deal();
    const going = await startLife();
    const mid = await nextRoute.POST(
      request('POST', `/api/v1/sessions/${going.sessionId}/next`, { body: { how: 'begin_now' } }),
      ctx({ sessionId: going.sessionId })
    );
    expect(mid.status).toBe(409);
    // Only the lives: no story session was ever made for this player.
    const rows = await db
      .select({ stage: t.storylineSessions.stage })
      .from(t.storylineSessions)
      .where(eq(t.storylineSessions.userId, accountA));
    expect(rows.every((r) => r.stage !== null)).toBe(true);
    // No episode, pause or season ever on a life's beat.
    const turns = await db
      .select()
      .from(t.storyTurns)
      .innerJoin(t.storylineSessions, eq(t.storylineSessions.id, t.storyTurns.sessionId))
      .where(and(eq(t.storylineSessions.userId, accountA), isNotNull(t.storyTurns.age)));
    for (const { story_turns: row } of turns) {
      expect(row.episode).toBeNull();
      expect(row.endsEpisode).toBeFalsy();
      expect(row.replyLater).toBeNull();
    }
  }, 120_000);

  it("standing drift: a finished life's people are left as they were", async () => {
    const { storylineId } = await endedLife();
    await settleAfterWork();
    const { driftedRows } = await import('@/lib/services/life/drift.service');
    const cast = await castOf(storylineId);
    // Main cast, close, and long unseen: exactly who drift moves in a story.
    await db
      .update(t.persons)
      .set({ castTier: 'main' })
      .where(
        inArray(
          t.persons.id,
          cast.map((c) => c.personId)
        )
      );
    const drifted = await driftedRows(
      accountA,
      cast.map((c) => ({
        personId: c.personId,
        closeness: 90,
        lastSeenAt: new Date(Date.now() - 90 * 24 * 60 * 60_000),
      }))
    );
    expect(cast.length).toBeGreaterThan(0);
    for (const member of cast) {
      expect(drifted.get(member.personId)).toMatchObject({ closeness: 90, drift: 0 });
    }
  }, 120_000);
});

describe('guests', () => {
  it('keep the beat limit, and a claimed life carries everything B3 added', async () => {
    const guest = await newGuest();
    const as = { token: guest.token };
    const { sessionId, storylineId } = await startLife(as);
    for (let i = 0; i < GUEST_BEAT_LIMIT; i++) await playOne(sessionId, 1, as);
    expect((await turn(sessionId, as)).status).toBe(403);
    // What B3 keeps on existing rows, set as play would.
    const cast = await castOf(storylineId);
    const rows = await turnsOf(sessionId);
    await db
      .update(t.storyTurns)
      .set({ lifeMarks: { healthRun: 1 } })
      .where(eq(t.storyTurns.id, rows[0].id));
    await db
      .update(t.characters)
      .set({ diedAtAge: 16, diedOn: rows[0].lifeDate })
      .where(eq(t.characters.id, cast[0].characterId));
    await db
      .update(t.storylineSessions)
      .set({ lifeFinalAge: 81 })
      .where(eq(t.storylineSessions.id, sessionId));

    // Signed up: a new account claims it.
    await db.delete(t.users).where(eq(t.users.id, accountA));
    signInAs(CLERK_B);
    const claimed = await claimRoute.POST(
      request('POST', '/api/v1/guests/claim', {
        headers: { 'x-bramble-guest': guest.token },
        body: { method: 'apple' },
      })
    );
    expect(claimed.status).toBe(200);
    const [owner] = await db.select().from(t.users).where(eq(t.users.clerkId, CLERK_B));
    const row = await sessionRow(sessionId);
    expect(row.userId).toBe(owner.id);
    expect(row.lifeFinalAge).toBe(81);
    expect(readMarks((await turnsOf(sessionId))[0].lifeMarks).healthRun).toBe(1);
    const after = (await castOf(storylineId)).find((c) => c.characterId === cast[0].characterId)!;
    expect(after).toMatchObject({ diedAtAge: 16, diedOn: rows[0].lifeDate });
    // No table was added: everything new is a column on a row already carried.
    expect(USER_OWNED_TABLES.length).toBeGreaterThan(0);
  }, 120_000);
});

describe('a whole life', () => {
  it("never stalls at a stage's edge: a writer that never lands a turning point and always asks for two months lives all six stages, and nothing is refused for the date", async () => {
    const { sessionId } = await startLife();
    // Two months, every time, whatever it is told; and never a turning point.
    turnFixture((vars) => ({
      sinceAmount: vars.history.recent.length === 0 && vars.history.summaries.length === 0 ? 0 : 2,
      sinceUnit: 'months',
      endsStage: false,
      stageHook: null,
    }));
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const all = await playUntil(sessionId, () => false, 6 * TURNING_POINT_BY + 4);
    const refusals = warned.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes('life_writing_rejected'));
    warned.mockRestore();

    expect(all.at(-1)!.told!.lifeEnd!.reason).toBe('old_age');
    // Nothing was thrown away, for the date or anything else: one write a situation.
    expect(refusals).toEqual([]);
    expect(turnCalls()).toHaveLength(all.length);

    const row = await sessionRow(sessionId);
    const rows = await turnsOf(sessionId);
    const started = row.lifeStartedOn!;
    for (const { stage, toAge } of LIFE_STAGES) {
      const inStage = rows.filter((r) => stageForAge(r.age!).stage === stage);
      // Forced at the 16th, every stage.
      expect(inStage).toHaveLength(TURNING_POINT_BY);
      if (toAge === null) continue;
      // The clock stays inside the stage, and only its 16th situation may
      // stand on the stage's last day: there is always time left to move in.
      const lastDay = stageEndsOn(started, stage)!;
      for (const [i, r] of inStage.entries()) {
        expect(r.lifeDate! <= lastDay).toBe(true);
        if (i < TURNING_POINT_BY - 1) expect(r.lifeDate! < lastDay).toBe(true);
      }
    }
    // What the player is shown of each jump is what the server stamped.
    for (const [i, { beat }] of all.entries()) {
      if (i === 0) continue;
      const months = monthsBetween(all[i - 1].beat.date, beat.date);
      expect(beat.jump?.months ?? 0).toBe(months);
    }
  }, 600_000);

  it('is lived from 16 through six stages to old age, and the next is dealt', async () => {
    const started = Date.now();
    const { sessionId, storylineId } = await startLife();
    const all = await playUntil(sessionId, () => false, 6 * TURNING_POINT_BY + 4);
    const end = all.at(-1)!;
    expect(end.told!.lifeEnd!.reason).toBe('old_age');

    // Six stages, each 12 to 16 situations, each but the last ending on a turning point.
    const rows = await turnsOf(sessionId);
    const byStage = LIFE_STAGES.map(
      ({ stage }) => rows.filter((row) => stageForAge(row.age!).stage === stage).length
    );
    expect(byStage).toHaveLength(6);
    for (const n of byStage) {
      expect(n).toBeGreaterThanOrEqual(TURNING_POINT_FROM);
      expect(n).toBeLessThanOrEqual(TURNING_POINT_BY);
    }
    const breaks = all.filter((p) => p.told?.stageBreak);
    expect(breaks.map((p) => p.told!.stageBreak!.stage.number)).toEqual([1, 2, 3, 4, 5]);
    expect(breaks.map((p) => p.told!.stageBreak!.nextAge)).toEqual(
      LIFE_STAGES.slice(1).map((s) => s.fromAge)
    );
    // The clock only ever goes forward, and each stage starts at its first age.
    const ages = rows.map((row) => row.age!);
    expect([...ages].sort((a, b) => a - b)).toEqual(ages);
    expect(rows.map((r) => r.lifeDate!)).toEqual([...rows.map((r) => r.lifeDate!)].sort());
    for (const { stage, fromAge } of LIFE_STAGES) {
      expect(rows.find((row) => stageForAge(row.age!).stage === stage)!.age).toBe(fromAge);
    }
    const finalAge = (await sessionRow(sessionId)).lifeFinalAge!;
    expect(ages.at(-1)).toBe(finalAge);
    expect(finalAge).toBeGreaterThanOrEqual(FINAL_AGE_MIN);
    expect(finalAge).toBeLessThanOrEqual(FINAL_AGE_MAX);
    // The twist was out by the end of the second stage.
    const revealedAt = (await sessionRow(sessionId)).twistRevealedAt!;
    const thirdStage = rows.find((row) => stageForAge(row.age!).stage === 3)!;
    expect(new Date(revealedAt).getTime()).toBeLessThan(new Date(thirdStage.createdAt).getTime());
    // Every stage had its forks.
    for (const { stage } of LIFE_STAGES) {
      const forks = rows.filter(
        (row) => stageForAge(row.age!).stage === stage && row.lifeKind === 'fork'
      );
      expect(forks.length).toBeGreaterThanOrEqual(2);
    }
    expect(props('stage_ended').map((p) => p.stage)).toEqual([1, 2, 3, 4, 5]);
    expect(props('stage_started').map((p) => p.stage)).toEqual([2, 3, 4, 5, 6]);
    expect(props('life_ended')).toMatchObject([{ reason: 'old_age', age: finalAge, stage: 6 }]);

    // Every finished stage was summed up, and the page was written from them.
    await settleAfterWork();
    const summaries = (await sessionRow(sessionId)).lifeSummaries as Record<string, string>;
    expect(Object.keys(summaries).sort()).toEqual(
      expect.arrayContaining(['1', '2', '3', '4', '5'])
    );
    const read = await session(sessionId);
    expect(read.endingStatus).toBe('ready');
    expect(read.lifeEnding.keyChoices).toHaveLength(3);
    expect(endingCalls().at(-1)!.prompt).toMatch(/## The stages/);

    // The people who died along the way stayed in the life as the dead.
    const cast = await castOf(storylineId);
    const dead = cast.filter((c) => c.diedAtAge !== null);
    expect(dead.length).toBeLessThan(cast.length);
    expect(props('life_cast_died')).toHaveLength(dead.length);

    // And the next life is dealt at once.
    const next = await deal();
    expect(next.status).toBe(201);
    const life = await meLife();
    expect(life.pastLives).toHaveLength(1);
    expect(life.pastLives[0]).toMatchObject({ sessionId, toAge: finalAge, reason: 'old_age' });
    console.log(
      `whole life: ${rows.length} situations (${byStage.join(', ')}), ended at ${finalAge}, ` +
        `${dead.length} of ${cast.length} died, in ${((Date.now() - started) / 1000).toFixed(1)}s`
    );
  }, 600_000);
});
