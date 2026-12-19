import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

/**
 * A life's forks, surfaces, group chats, bank, new people and fading (the
 * life game, unit B2b), through the real routes, with the phone's apps and
 * the laptop on for the player (`PHONE_APPS`, `MORE_SURFACES`).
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
  return {
    env: { ...actual.env, BRAMBLE_AI_MODE: 'fake', PHONE_APPS: 'on', MORE_SURFACES: 'on' },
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
const { lifeSheetSchema } = await import('@/lib/life/deal/sheet');
const { MIN_IOS_BUILD_FOR_LIVES } = await import('@/lib/api/client-version');
const { readRoll } = await import('@/lib/life/roll');
const { readOutcome } = await import('@/lib/life/play');
const { dateLabelOf } = await import('@/lib/life/clock');
const { stageForAge } = await import('@/lib/life/stages');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { leaksTwist, twistTells } = await import('@/lib/life/guard');
const { env } = await import('@/env');
const sessionReader = await import('@/lib/services/sessions/sessions.reader');
const sessionWriter = await import('@/lib/services/sessions/sessions.writer');
const personRoute = await import('@/app/api/v1/people/[personId]/route');
const textsRoute = await import('@/app/api/v1/me/phone/texts/route');
const tabRoute = await import('@/app/api/v1/me/phone/tab/route');
const soonRoute = await import('@/app/api/v1/me/phone/soon/route');
const { LIFE_CHECK_MARKERS } = await import('@/lib/onboarding/safety');
const turnsService = await import('@/lib/services/generation/turns.service');
type LifeTurnVars = import('@/lib/ai/prompts/life-play.prompt').LifeTurnVars;
type LifeTurnOutput = import('@/lib/ai/prompts/life-play.prompt').LifeTurnOutput;
type LifeConsequenceVars = import('@/lib/ai/prompts/life-play.prompt').LifeConsequenceVars;
type LifeConsequenceOutput = import('@/lib/ai/prompts/life-play.prompt').LifeConsequenceOutput;

const dealRoute = await import('@/app/api/v1/life/deal/route');
const startRoute = await import('@/app/api/v1/life/deal/start/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');

const CLERK_A = 'user_life_forks_a';
const CLERK_B = 'user_life_forks_b';
const CLERKS = [CLERK_A, CLERK_B];

const LIFE_BUILD = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES})`;
const UNDER_GATE = `ios/2.0 (${MIN_IOS_BUILD_FOR_LIVES - 1})`;
const OLD_BUILD = 'ios/1.3 (61)';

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
  auth.clerkIdentity.mockResolvedValue({ email: `${clerkId}@life-forks.local`, verified: true });
}

async function makeAccount(clerkId: string): Promise<string> {
  const [row] = await db
    .insert(t.users)
    .values({ clerkId, email: `${clerkId}@life-forks.local` })
    .returning({ id: t.users.id });
  return row.id;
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

async function cleanUp() {
  await Promise.allSettled(afterWork.splice(0));
  await db.delete(t.users).where(inArray(t.users.clerkId, CLERKS));
}

let accountA: string;
const settleDefaults = { ...turnsService.lifeSettleTimes };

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

/** A plain situation, two months after the last, with anything in `over` in its place. */
const situation = (vars: LifeTurnVars, over: Partial<LifeTurnOutput> = {}): LifeTurnOutput => ({
  ...LIFE_TURN_BLANK,
  kind: 'temptation',
  revealsTwist: false,
  sinceAmount: vars.history.recent.length === 0 && vars.history.summaries.length === 0 ? 0 : 2,
  sinceUnit: 'months',
  headline: 'Something comes up.',
  surfaceKind: 'none',
  clockTime: null,
  notifications: [],
  narrative: 'You have to decide.',
  choices: [option('say yes', { risk: 'risky' }), option('say no', { risk: 'safe' })],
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
  reputationStep: null,
  reputationReason: null,
  standing: [],
  facts: [],
  newPeople: [],
  ...over,
});

const sheetOf = async (storylineId: string) =>
  lifeSheetSchema.parse(
    (await db.select().from(t.storylines).where(eq(t.storylines.id, storylineId)))[0].lifeSheet
  );
/** The plainest way to give a twist away: saying it. */
const leak = (sheet: { twist: { label: string } }) => `The truth is ${sheet.twist.label}.`;
const turnCalls = () => getFakeGenerator().calls.filter((c) => c.promptName === 'life.turn');
const outcomeCalls = () =>
  getFakeGenerator().calls.filter((c) => c.promptName === 'life.consequence');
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

beforeAll(cleanUp);
afterAll(cleanUp);

beforeEach(async () => {
  await cleanUp();
  vi.clearAllMocks();
  captured.length = 0;
  registerFixtures(getFakeGenerator());
  getFakeGenerator().calls.length = 0;
  Object.assign(turnsService.lifeSettleTimes, settleDefaults);
  accountA = await makeAccount(CLERK_A);
  signInAs(CLERK_A);
});

const { forkSlots } = await import('@/lib/life/forks');
const { readFacts } = await import('@/lib/life/play');
const { readGroups } = await import('@/lib/life/groups');
const { centsPerStep } = await import('@/lib/life/money');
const { FADE_PER_YEAR, FADE_FLOOR, FAMILY_FADE_FLOOR, fadeFloor } = await import('@/lib/life/fade');
const { MAX_JOINERS_PER_STAGE } = await import('@/lib/life/joiners');
const { baselineFor } = await import('@/lib/life/standing');
const { weekdayOf, daysBetween } = await import('@/lib/phone/soon/dates');
const { turnView } = await import('@/lib/api/views');
const groupThreadRoute = await import('@/app/api/v1/me/phone/texts/groups/[groupId]/route');
const storylineRoute = await import('@/app/api/v1/storylines/[storylineId]/route');

const BARS = ['happiness', 'health', 'money', 'reputation'] as const;
const mutableEnv = env as {
  PHONE_APPS: 'admins' | 'on' | 'off';
  MORE_SURFACES: 'admins' | 'on' | 'off';
};
const turnFixture = (write: (vars: LifeTurnVars, n: number) => Partial<LifeTurnOutput>) => {
  let n = 0;
  getFakeGenerator().register(lifeTurnPrompt, ({ vars }) => situation(vars, write(vars, n++)));
};
const outcomeFixture = (
  write: (vars: LifeConsequenceVars) => Partial<LifeConsequenceOutput> = () => ({})
) => getFakeGenerator().register(lifeConsequencePrompt, ({ vars }) => outcome(write(vars)));
/** The short handle the writer names someone by. */
const handle = (vars: { cast: Array<{ characterId: string }> }, i = 0) =>
  shortId(vars.cast[i].characterId);
const get = (
  route: { GET: (req: Request, c: never) => Promise<Response> },
  path: string,
  options?: Options,
  params: object = {}
) => route.GET(request('GET', path, options), ctx(params) as never);
const tabOf = async (options?: Options) =>
  (await get(tabRoute as never, '/api/v1/me/phone/tab', options)).json();
const soonOf = async (options?: Options) =>
  (await get(soonRoute as never, '/api/v1/me/phone/soon', options)).json();
const textsOf = async (options?: Options) =>
  (await get(textsRoute as never, '/api/v1/me/phone/texts', options)).json();
const standingOf = async (personId: string) =>
  (await db.select().from(t.personStandings).where(eq(t.personStandings.personId, personId)))[0];
/** The life's cast (never the character), with what each is to them. */
async function castOf(storylineId: string) {
  const rows = await db
    .select({
      characterId: t.characters.id,
      personId: t.persons.id,
      name: t.persons.name,
      joinedAtAge: t.characters.joinedAtAge,
      isSelf: t.persons.isSelf,
    })
    .from(t.characters)
    .innerJoin(t.persons, eq(t.persons.id, t.characters.personId))
    .where(eq(t.characters.storylineId, storylineId))
    .orderBy(asc(t.characters.createdAt), asc(t.characters.id));
  const self = rows.find((row) => row.isSelf)!;
  const relationships = await db.select().from(t.personRelationships);
  return rows
    .filter((row) => !row.isSelf)
    .map((row) => ({
      ...row,
      relationship:
        relationships.find(
          (r) =>
            (r.personAId === row.personId && r.personBId === self.personId) ||
            (r.personBId === row.personId && r.personAId === self.personId)
        )?.relationshipType ?? null,
    }));
}
const setMoney = (userId: string, money: number) =>
  db.update(t.playerLife).set({ money }).where(eq(t.playerLife.userId, userId));
/** One beat written and answered; the beat, what the answer said, and the stored row. */
async function beatAndAnswer(sessionId: string, pick = 0) {
  const res = await turn(sessionId);
  expect(res.status).toBe(200);
  const { turn: beat } = await res.json();
  const answered = await answer(sessionId, beat.id, beat.choices[pick].id);
  expect(answered.status).toBe(200);
  const told = await answered.json();
  const [row] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, beat.id));
  return { beat, result: told.result, row };
}
const forkChoices = () => [
  option('ohio state', {
    risk: 'safe',
    hint: 'Close to home, and cheap',
    fact: 'You went to Ohio State.',
  }),
  option('nyu', { risk: 'risky', hint: 'far, and expensive', fact: 'you went to nyu' }),
];

beforeEach(() => {
  mutableEnv.PHONE_APPS = 'on';
  mutableEnv.MORE_SURFACES = 'on';
});

describe('big forks', () => {
  it('come when the server says: named options with hints, on the wire only for a fork, and still rolled', async () => {
    const { sessionId } = await startLife();
    const due: boolean[] = [];
    turnFixture((vars) => {
      due.push(vars.decision.fork === true);
      return vars.decision.fork ? { kind: 'fork', choices: forkChoices() } : {};
    });
    outcomeFixture();
    const [first] = forkSlots(1);
    for (let i = 1; i < first; i++) {
      const { beat } = await beatAndAnswer(sessionId);
      expect(beat).not.toHaveProperty('fork');
      for (const choice of beat.choices) expect(choice).not.toHaveProperty('hint');
    }
    getFakeGenerator().calls.length = 0;
    captured.length = 0;
    const res = await turn(sessionId);
    const { turn: fork } = await res.json();
    // Told once, at its slot, and never before.
    expect(due).toEqual([...Array(first - 1).fill(false), true]);
    expect(turnCalls()[0].prompt).toContain('This situation is a big fork');
    expect(fork.fork).toBe(true);
    expect(fork.choices.map((c: { label: string; hint: string }) => [c.label, c.hint])).toEqual([
      ['ohio state', 'close to home, and cheap'],
      ['nyu', 'far, and expensive'],
    ]);
    // A hint is words: never a number or odds. The fact stays on the server.
    for (const choice of fork.choices) expect(choice.hint).not.toMatch(/\d|%|odds|chance/);
    expect(JSON.stringify(fork)).not.toMatch(/"fact"|went to/);
    // A fork is answered by an option, never by the reader's own words.
    expect(fork.typable).toBeNull();
    expect(only('beat_played')[0].event.properties).toMatchObject({ life: true, fork: true });
    const [stored] = (await turnsOf(sessionId)).slice(-1);
    expect(stored.lifeKind).toBe('fork');

    // Picking is still a roll, and the pick is a fact of the life for good.
    const answered = await (await answer(sessionId, fork.id, fork.choices[0].id)).json();
    expect(['great', 'ordinary', 'bad']).toContain(answered.result.tier);
    const [choice] = await db
      .select()
      .from(t.turnChoices)
      .where(eq(t.turnChoices.id, fork.choices[0].id));
    expect(readRoll(choice.roll)).not.toBeNull();
    const facts = readFacts((await sessionRow(sessionId)).lifeFacts);
    expect(facts).toContainEqual({ text: 'you went to ohio state.', age: fork.age, fork: true });
    expect(facts.some((fact) => fact.text.includes('nyu'))).toBe(false);
    // Answering again changes nothing.
    await answer(sessionId, fork.id, fork.choices[0].id);
    expect(readFacts((await sessionRow(sessionId)).lifeFacts).filter((f) => f.fork)).toHaveLength(
      1
    );

    // The next situation is told it as a fact, and is not a fork.
    getFakeGenerator().calls.length = 0;
    const next = await (await turn(sessionId)).json();
    expect(turnCalls()[0].prompt).toContain('you went to ohio state.');
    expect(turnCalls()[0].prompt).toContain('This situation is not a big fork');
    expect(next.turn).not.toHaveProperty('fork');
    expect(JSON.stringify(captured)).not.toMatch(/ohio|nyu/i);
  });

  it('are never the writer’s call: a beat it calls a fork on its own is an ordinary one', async () => {
    const { sessionId } = await startLife();
    turnFixture(() => ({ kind: 'fork', choices: forkChoices() }));
    const { turn: beat } = await (await turn(sessionId)).json();
    expect(beat).not.toHaveProperty('fork');
    for (const choice of beat.choices) expect(choice).not.toHaveProperty('hint');
    const [stored] = await turnsOf(sessionId);
    expect(stored.lifeKind).toBe('temptation');
    const choices = await db.select().from(t.turnChoices).where(eq(t.turnChoices.turnId, beat.id));
    for (const choice of choices) expect(choice).toMatchObject({ hint: null, fact: null });
    await answer(sessionId, beat.id, beat.choices[0].id);
    expect(readFacts((await sessionRow(sessionId)).lifeFacts).filter((f) => f.fork)).toEqual([]);
  });

  it('stay due until one is really written: a hint with a number is no fork', async () => {
    const { sessionId } = await startLife();
    const due: boolean[] = [];
    turnFixture((vars, n) => {
      due.push(vars.decision.fork === true);
      if (!vars.decision.fork) return {};
      const choices = forkChoices();
      // The first time, a hint that gives odds.
      if (n === forkSlots(1)[0] - 1)
        choices[1] = { ...choices[1], hint: '70% chance it works out' };
      return { kind: 'fork', choices };
    });
    outcomeFixture();
    const [slot] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    const { beat: spoiled } = await beatAndAnswer(sessionId);
    expect(spoiled).not.toHaveProperty('fork');
    expect(JSON.stringify(spoiled)).not.toContain('70%');
    const { beat: fork } = await beatAndAnswer(sessionId);
    expect(fork.fork).toBe(true);
    const { beat: after } = await beatAndAnswer(sessionId);
    expect(after).not.toHaveProperty('fork');
    expect(due).toEqual([...Array(slot - 1).fill(false), true, true, false]);
  });

  it('are shown to an app that does not play lives as a plain beat', async () => {
    const { sessionId } = await startLife();
    turnFixture((vars) => (vars.decision.fork ? { kind: 'fork', choices: forkChoices() } : {}));
    outcomeFixture();
    for (let i = 1; i < forkSlots(1)[0]; i++) await beatAndAnswer(sessionId);
    const { turn: fork } = await (await turn(sessionId)).json();
    const stored = (await sessionReader.getTurn(db, fork.id))!;
    for (const client of [undefined, { phoneApps: true }, { phoneApps: true, lives: false }]) {
      const view = turnView(stored, undefined, client);
      expect(view).not.toHaveProperty('fork');
      for (const choice of view.choices) expect(choice).not.toHaveProperty('hint');
    }
    expect(turnView(stored, undefined, { phoneApps: true, lives: true }).fork).toBe(true);
    // And through the routes, the session is simply not there for them.
    expect((await turn(sessionId, { build: UNDER_GATE })).status).toBe(404);
  });
});

describe('every surface, on the life’s clock', () => {
  it('writes a DM, an email, an invite and a boarding pass on the life’s date, decades from the real one', async () => {
    const { sessionId } = await startLife();
    await beatAndAnswer(sessionId);
    await ageTo(sessionId, 31, 2);
    const kinds: LifeTurnOutput['surfaceKind'][] = [
      'dm_messages',
      'email',
      'calendar_invite',
      'boarding_pass',
    ];
    let offered: readonly string[] = [];
    turnFixture((vars, n) => {
      offered = vars.surfaces ?? [];
      const who = handle(vars);
      return {
        sinceAmount: 3,
        sinceUnit: 'days',
        surfaceKind: kinds[n],
        clockTime: '9:41',
        notifications:
          kinds[n] === 'dm_messages' ? [{ senderCharacterId: who, text: 'you up' }] : [],
        emailFrom: 'harlow property group',
        emailSubject: 'your lease',
        emailBody: 'It is up for renewal.',
        inviteFromCharacterId: who,
        inviteTitle: 'dinner',
        inviteDay: 'weekday',
        inviteWeekday: 'saturday',
        inviteTime: '19:00',
        tripFromCode: 'CMH',
        tripFromCity: 'columbus',
        tripToCode: 'TUS',
        tripToCity: 'tucson',
        tripDateLabel: 'FRI 12/18',
        tripBoardsLabel: '9:40 PM',
        tripGate: 'B12',
        tripSeat: '14A',
        tripFlight: 'BR 214',
        tripInDays: 2,
        choices: [
          option('go', { act: 'calendar_accept', reply: 'ok' }),
          option('skip', { act: 'calendar_decline' }),
        ],
      };
    });
    outcomeFixture();
    const realYear = new Date().getUTCFullYear();

    const dm = await beatAndAnswer(sessionId);
    expect(offered).toEqual(
      expect.arrayContaining([
        'group_messages',
        'dm_messages',
        'bank_transaction',
        'calendar_invite',
        'email',
        'boarding_pass',
      ])
    );
    expect(Number(dm.beat.date.slice(0, 4))).toBeGreaterThan(realYear + 10);
    expect(dm.beat.surfaces[0]).toMatchObject({
      type: 'dm_messages',
      dateLabel: dateLabelOf(dm.beat.date),
    });

    const email = await beatAndAnswer(sessionId);
    expect(email.beat.surfaces[0]).toMatchObject({
      type: 'email',
      from: 'harlow property group',
      subject: 'your lease',
    });
    expect(email.beat.choices[0].reply).toBe('ok');

    // "saturday" is the life's coming Saturday, never this week's.
    const invite = await beatAndAnswer(sessionId);
    const surface = invite.beat.surfaces[0];
    expect(surface.type).toBe('calendar_invite');
    expect(weekdayOf(surface.date)).toBe(6);
    expect(daysBetween(invite.beat.date, surface.date)).toBeGreaterThanOrEqual(0);
    expect(daysBetween(invite.beat.date, surface.date)).toBeLessThan(7);
    expect(invite.beat.choices[0].act).toEqual({ type: 'calendar_accept', surface: 0 });
    // Accepted: on the calendar, on the life's date.
    const [plan] = await db.select().from(t.plans).where(eq(t.plans.turnId, invite.beat.id));
    expect(plan).toMatchObject({
      localDate: surface.date,
      timeZone: 'UTC',
      status: 'accepted',
      approximate: false,
    });
    const soon = await soonOf();
    expect(soon.today).toBe((await sessionRow(sessionId)).lifeDate);
    expect(soon.comingUp.map((p: { id: string }) => p.id)).toContain(plan.id);
    expect((await db.select().from(t.plans).where(eq(t.plans.id, plan.id)))[0].status).toBe(
      'accepted'
    );

    const trip = await beatAndAnswer(sessionId);
    const pass = trip.beat.surfaces[0];
    expect(pass.type).toBe('boarding_pass');
    // Printed from the life's calendar, two days on: never what the writer put.
    expect(pass.dateLabel).not.toBe('FRI 12/18');
    expect(pass.dateLabel.slice(4)).toMatch(/^\d\d\/\d\d$/);

    // Once the life's date passes it, the plan is past: by the life's clock.
    await ageTo(sessionId, 33);
    const later = await soonOf();
    expect(later.comingUp).toEqual([]);
    expect((await db.select().from(t.plans).where(eq(t.plans.id, plan.id)))[0].status).toBe('past');
    // An app that doesn't play lives sees nothing of it.
    const old = await soonOf({ build: UNDER_GATE });
    expect(JSON.stringify(old)).not.toContain(plan.id);
    expect(old.today).not.toBe(later.today);
  });

  it('follows what stories do without the phone’s apps: a DM as texts, money as a plain beat', async () => {
    mutableEnv.PHONE_APPS = 'off';
    mutableEnv.MORE_SURFACES = 'off';
    const { sessionId } = await startLife();
    let offered: readonly string[] = [];
    turnFixture((vars, n) => {
      offered = vars.surfaces ?? [];
      return n === 0
        ? {
            surfaceKind: 'dm_messages',
            clockTime: '9:41',
            notifications: [{ senderCharacterId: handle(vars), text: 'you up' }],
          }
        : {
            surfaceKind: 'bank_transaction',
            bankKind: 'received',
            bankCharacterId: handle(vars),
            bankAmount: 20,
            bankNote: 'gas',
          };
    });
    outcomeFixture();
    const dm = await beatAndAnswer(sessionId);
    expect(offered).toEqual(['none', 'imessage_notifications', 'group_messages']);
    expect(dm.beat.surfaces.map((s: { type: string }) => s.type)).toEqual([
      'imessage_notifications',
    ]);
    const bank = await beatAndAnswer(sessionId);
    expect(bank.beat.surfaces).toEqual([]);
    expect(
      await db.select().from(t.turnSurfaces).where(eq(t.turnSurfaces.turnId, bank.beat.id))
    ).toEqual([]);
  });
});

describe('the bank and the money bar', () => {
  const moneyChange = async (turnId: string) =>
    (await db.select().from(t.playerLifeChanges).where(eq(t.playerLifeChanges.turnId, turnId)))[0];
  const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0);

  it('writes a ledger entry for every move of the money bar, the same way round, scaled to the stage', async () => {
    const { sessionId, storylineId } = await startLife();
    const opening = (await sheetOf(storylineId)).startingBalanceCents;
    expect((await tabOf()).balance.cents).toBe(opening);
    turnFixture(() => ({}));
    await setMoney(accountA, 50);

    // Up: the bar's step, in a teen's dollars.
    outcomeFixture(() => ({
      moneyStep: 3,
      moneyReason: 'wages',
      happinessStep: null,
      happinessReason: null,
    }));
    const up = await beatAndAnswer(sessionId, 1);
    const stepUp = (await moneyChange(up.beat.id))?.moneyDelta ?? 0;
    const stored = readOutcome(up.row.outcome)!;
    let balance = opening;
    if (stepUp !== 0) {
      expect(stored.moneyCents).toBe(stepUp * centsPerStep(1));
      expect(sign(stored.moneyCents!)).toBe(sign(stepUp));
      balance += stored.moneyCents!;
    } else {
      expect(stored.moneyCents).toBeNull();
    }
    let tab = await tabOf();
    expect(tab.balance.cents).toBe(balance);
    if (stepUp > 0) {
      expect(tab.activity[0]).toMatchObject({
        id: `outcome:${up.beat.id}`,
        kind: 'received',
        status: 'paid',
        person: null,
        merchant: null,
        note: 'wages',
        amount: { cents: stepUp * centsPerStep(1) },
        change: { cents: stepUp * centsPerStep(1) },
        turnId: up.beat.id,
        // The life's date, never the real day it was played.
        lifeDate: up.beat.date,
        dateLabel: dateLabelOf(up.beat.date),
      });
    }
    // The app is never told the money, only which way the bar went.
    expect(JSON.stringify(up.result)).not.toMatch(/cents|\d/);

    // Down, while the bar is above zero: never more than the account holds.
    outcomeFixture(() => ({ moneyStep: -5, moneyReason: 'fees', happinessStep: -1 }));
    const down = await beatAndAnswer(sessionId, 1);
    const stepDown = (await moneyChange(down.beat.id))?.moneyDelta ?? 0;
    const cents = readOutcome(down.row.outcome)!.moneyCents;
    if (stepDown < 0) {
      const want = Math.min(-stepDown * centsPerStep(1), Math.max(0, balance));
      expect(cents).toBe(want === 0 ? null : -want);
    }
    balance += cents ?? 0;
    tab = await tabOf();
    expect(tab.balance.cents).toBe(balance);
    expect(tab.balance.cents).toBeGreaterThanOrEqual(0);
    expect(tab.overdrawn).toBe(false);

    // And an adult's money is hundreds: the same step is worth ten times it.
    await ageTo(sessionId, 20);
    outcomeFixture(() => ({ moneyStep: 2, moneyReason: 'wages', happinessStep: null }));
    const adult = await beatAndAnswer(sessionId, 1);
    const stepAdult = (await moneyChange(adult.beat.id))?.moneyDelta ?? 0;
    if (stepAdult !== 0) {
      expect(readOutcome(adult.row.outcome)!.moneyCents).toBe(stepAdult * centsPerStep(2));
      expect(centsPerStep(2)).toBeGreaterThanOrEqual(10 * centsPerStep(1));
    }
    // Nothing of it in analytics: which bar and which way only.
    expect(JSON.stringify(captured)).not.toMatch(/cents|wages|fees/);
  });

  it('goes below zero only when the money bar is at zero, and says so', async () => {
    const { sessionId, storylineId } = await startLife();
    const opening = (await sheetOf(storylineId)).startingBalanceCents;
    turnFixture(() => ({}));
    outcomeFixture(() => ({ moneyStep: -4, moneyReason: 'rent', happinessStep: -1 }));
    await setMoney(accountA, 0);
    // A great roll drops a step down (the roll is the fact), so play until
    // one that isn't: one in ten is, at most.
    let played = await beatAndAnswer(sessionId, 1);
    for (let i = 0; i < 8 && readOutcome(played.row.outcome)!.tier === 'great'; i++) {
      expect(readOutcome(played.row.outcome)!.moneyCents).toBeNull();
      played = await beatAndAnswer(sessionId, 1);
    }
    const { beat, row } = played;
    // The bar had nowhere to go; the whole step is owed all the same.
    expect((await barsOf(accountA)).money).toBe(0);
    const cents = readOutcome(row.outcome)!.moneyCents!;
    expect(cents).toBeLessThan(0);
    expect(Math.abs(cents) % centsPerStep(1)).toBe(0);
    const tab = await tabOf();
    expect(tab.balance.cents).toBe(opening + cents);
    expect(tab.overdrawn).toBe(tab.balance.cents < 0);
    if (opening + cents < 0) {
      expect(tab.balance.label).toMatch(/^−\$/);
    }
    expect(tab.activity[0]).toMatchObject({
      id: `outcome:${beat.id}`,
      kind: 'purchase',
      note: 'money out',
    });

    // Overdrawn for certain: an account that opened empty.
    await db.execute(
      sql`update storylines set life_sheet = jsonb_set(life_sheet, '{startingBalanceCents}', '0') where id = ${storylineId}`
    );
    const empty = await tabOf();
    expect(empty.balance.cents).toBe(cents);
    expect(empty.overdrawn).toBe(true);
    expect(empty.balance.label).toMatch(/^−\$/);
    // The story game's account, which an older app is shown, has no such key.
    const old = await tabOf({ build: UNDER_GATE });
    expect(old).not.toHaveProperty('overdrawn');
    expect(JSON.stringify(old)).not.toContain('outcome:');
  });

  it('moves the bar the way a bank beat moved the money, whatever the outcome writer said', async () => {
    const { sessionId, storylineId } = await startLife();
    const opening = (await sheetOf(storylineId)).startingBalanceCents;
    await setMoney(accountA, 50);
    turnFixture((vars) => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: 'received',
      bankCharacterId: handle(vars),
      bankAmount: 40,
      bankNote: 'for the tickets',
    }));
    // The writer says money went down; the bank says it came in.
    outcomeFixture(() => ({ moneyStep: -3, moneyReason: 'tickets' }));
    getFakeGenerator().calls.length = 0;
    const { beat, row, result } = await beatAndAnswer(sessionId, 1);
    expect(beat.surfaces[0]).toMatchObject({
      type: 'bank_transaction',
      kind: 'received',
      amount: { cents: 4_000 },
      dateLabel: dateLabelOf(beat.date),
    });
    expect(outcomeCalls()[0].prompt).toContain('Money moved: money came into their account');
    // $40 at 16 is three steps up; the surface is the only entry.
    expect((await moneyChange(beat.id)).moneyDelta).toBe(3);
    expect(result.bars).toContainEqual(expect.objectContaining({ bar: 'money', moved: 'up' }));
    expect(readOutcome(row.outcome)!.moneyCents).toBeNull();
    const tab = await tabOf();
    expect(tab.balance.cents).toBe(opening + 4_000);
    expect(tab.activity).toHaveLength(1);
    expect(tab.activity[0]).toMatchObject({
      kind: 'received',
      lifeDate: beat.date,
      change: { cents: 4_000 },
    });
    // The roll is still the fact: the bars agree with its tier.
    const total = BARS.reduce(
      (sum, bar) => sum + (readOutcome(row.outcome)!.bars.find((b) => b.bar === bar)?.delta ?? 0),
      0
    );
    const tier = readOutcome(row.outcome)!.tier;
    if (tier === 'great') expect(total).toBeGreaterThan(0);
    if (tier === 'bad' || tier === 'disaster') expect(total).toBeLessThan(0);
  });

  it('moves the bar down only when a request is paid, and never lets a bank beat overdraw', async () => {
    const { sessionId, storylineId } = await startLife();
    await db.execute(
      sql`update storylines set life_sheet = jsonb_set(life_sheet, '{startingBalanceCents}', '5000') where id = ${storylineId}`
    );
    await setMoney(accountA, 50);
    turnFixture((vars, n) => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: n < 2 ? 'request' : 'sent',
      bankCharacterId: handle(vars),
      // More than the account holds: written down to it.
      bankAmount: n < 2 ? 30 : 60,
      bankNote: 'pizza',
      choices: [option('pay', { act: 'bank_pay' }), option('not now', { act: 'bank_decline' })],
    }));
    outcomeFixture(() => ({ moneyStep: 2 }));

    const declined = await beatAndAnswer(sessionId, 1);
    expect(declined.beat.choices.map((c: { act: unknown }) => c.act)).toEqual([
      { type: 'bank_pay', surface: 0 },
      { type: 'bank_decline', surface: 0 },
    ]);
    // Not paid: no money moved in the bank, so the outcome's own step stands.
    expect((await moneyChange(declined.beat.id))?.moneyDelta ?? 0).toBeGreaterThanOrEqual(0);
    await setMoney(accountA, 50);
    const before = (await tabOf()).balance.cents;

    const paid = await beatAndAnswer(sessionId, 0);
    expect((await moneyChange(paid.beat.id)).moneyDelta).toBe(-2);
    expect(paid.result.bars).toContainEqual(
      expect.objectContaining({ bar: 'money', moved: 'down' })
    );
    expect((await tabOf()).balance.cents).toBe(before - 3_000);

    const sent = await beatAndAnswer(sessionId, 0);
    const left = before - 3_000;
    expect(sent.beat.surfaces[0].amount.cents).toBe(Math.min(6_000, left));
    expect((await moneyChange(sent.beat.id)).moneyDelta).toBeLessThan(0);
    expect((await tabOf()).balance.cents).toBe(0);
  });
});

describe('group chats', () => {
  const groupBeat = (vars: LifeTurnVars, over: Partial<LifeTurnOutput> = {}) => ({
    surfaceKind: 'group_messages' as const,
    clockTime: '9:41',
    notifications: [
      { senderCharacterId: handle(vars, 1), text: 'not it' },
      { senderCharacterId: handle(vars, 0), text: 'who left the door open\nanswer me' },
    ],
    groupName: 'The House',
    groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1)],
    choices: [option('own up', { reply: 'it was me' }), option('say nothing')],
    ...over,
  });

  it('is its own surface, in one named thread that lasts, with the reply sent to the group', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    turnFixture((vars, n) => {
      if (n === 0) return groupBeat(vars);
      if (n === 1) return {};
      // Later: the same group, named by its id, with someone new to it.
      const group = vars.groups![0];
      return groupBeat(vars, {
        groupId: shortId(group.id),
        groupName: null,
        groupMemberCharacterIds: [],
        notifications: [{ senderCharacterId: handle(vars, 2), text: 'what did i miss' }],
      });
    });
    outcomeFixture();
    const first = await beatAndAnswer(sessionId, 0);
    const surface = first.beat.surfaces[0];
    expect(surface).toEqual({
      type: 'group_messages',
      clockTime: '9:41',
      dateLabel: dateLabelOf(first.beat.date),
      group: { id: expect.any(String), name: 'the house' },
      // Newest first, one message a line, as texts are.
      messages: [
        { sender: { id: cast[1].personId, name: cast[1].name, isSelf: false }, text: 'not it' },
        { sender: { id: cast[0].personId, name: cast[0].name, isSelf: false }, text: 'answer me' },
        {
          sender: { id: cast[0].personId, name: cast[0].name, isSelf: false },
          text: 'who left the door open',
        },
      ],
    });
    expect(first.beat.choices[0].reply).toBe('it was me');
    expect(readGroups((await sessionRow(sessionId)).lifeGroups)).toEqual([
      {
        id: surface.group.id,
        name: 'the house',
        members: [cast[0].characterId, cast[1].characterId],
      },
    ]);

    await beatAndAnswer(sessionId, 1);
    getFakeGenerator().calls.length = 0;
    const again = await beatAndAnswer(sessionId, 1);
    // The writer was shown the group, and what it wrote landed in it.
    expect(turnCalls()[0].prompt).toContain(
      `[${shortId(surface.group.id)}] the house: ${cast[0].name}, ${cast[1].name}`
    );
    expect(again.beat.surfaces[0].group).toEqual(surface.group);
    expect(readGroups((await sessionRow(sessionId)).lifeGroups)[0].members).toEqual(
      [0, 1, 2].map((i) => cast[i].characterId)
    );

    // The texts app: the group is its own thread, beside the people's.
    const texts = await textsOf();
    expect(texts.groups).toHaveLength(1);
    expect(texts.groups[0]).toMatchObject({
      group: surface.group,
      lastMessage: { from: 'them', text: 'what did i miss', sender: { name: cast[2].name } },
      unread: false,
    });
    expect(texts.groups[0].people.map((p: { name: string }) => p.name).sort()).toEqual(
      [cast[0].name, cast[1].name, cast[2].name].sort()
    );
    // A group's messages are in no one's own thread.
    expect(JSON.stringify(texts.threads)).not.toContain('who left the door open');
    const thread = await (
      await get(
        groupThreadRoute as never,
        `/api/v1/me/phone/texts/groups/${surface.group.id}`,
        undefined,
        { groupId: surface.group.id }
      )
    ).json();
    expect(
      thread.thread.messages.map(
        (m: { from: string; sender: { name: string } | null; text: string }) => [
          m.from,
          m.sender?.name ?? null,
          m.text,
        ]
      )
    ).toEqual([
      ['them', cast[0].name, 'who left the door open'],
      ['them', cast[0].name, 'answer me'],
      ['them', cast[1].name, 'not it'],
      ['you', null, 'it was me'],
      ['them', cast[2].name, 'what did i miss'],
    ]);
    expect(thread.thread.messages[0].dateLabel).toBe(dateLabelOf(first.beat.date));

    // An app that doesn't play lives: no key, no thread, and never the type.
    const old = await textsOf({ build: UNDER_GATE });
    expect(old).not.toHaveProperty('groups');
    expect(JSON.stringify(old)).not.toContain('the house');
    const gone = await get(
      groupThreadRoute as never,
      `/api/v1/me/phone/texts/groups/${surface.group.id}`,
      { build: UNDER_GATE },
      { groupId: surface.group.id }
    );
    expect(gone.status).toBe(404);
    const stored = (await sessionReader.getTurn(db, first.beat.id))!;
    for (const client of [undefined, { phoneApps: true }, { phoneApps: false, lives: false }]) {
      const view = turnView(stored, undefined, client);
      expect(view.surfaces.map((s) => s.type)).toEqual(['imessage_notifications']);
      expect(JSON.stringify(view)).not.toMatch(/group_messages|"group"/);
    }
    // And someone else's account can't read it.
    await makeAccount(CLERK_B);
    signInAs(CLERK_B);
    const other = await get(
      groupThreadRoute as never,
      `/api/v1/me/phone/texts/groups/${surface.group.id}`,
      undefined,
      { groupId: surface.group.id }
    );
    expect(other.status).toBe(404);
  });

  it('only ever has senders from the life’s cast, and one person alone is ordinary texts', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    turnFixture((vars, n) =>
      n === 0
        ? groupBeat(vars, {
            notifications: [
              { senderCharacterId: 'nobody', text: 'hi from a stranger' },
              { senderCharacterId: handle(vars, 1), text: 'not it' },
              { senderCharacterId: handle(vars, 0), text: 'who left the door open' },
            ],
          })
        : groupBeat(vars, {
            groupName: 'Just Us',
            groupMemberCharacterIds: [handle(vars, 0)],
            notifications: [{ senderCharacterId: handle(vars, 0), text: 'hey' }],
          })
    );
    outcomeFixture();
    const first = await beatAndAnswer(sessionId, 1);
    expect(
      first.beat.surfaces[0].messages.map((m: { sender: { id: string } }) => m.sender.id)
    ).toEqual([cast[1].personId, cast[0].personId]);
    expect(JSON.stringify(first.beat)).not.toContain('stranger');
    const alone = await beatAndAnswer(sessionId, 1);
    expect(alone.beat.surfaces[0].type).toBe('imessage_notifications');
    expect(readGroups((await sessionRow(sessionId)).lifeGroups)).toHaveLength(1);
  });
});

describe('new people join the life', () => {
  const joiner = (over: object = {}) => ({
    name: 'Zebedee',
    relationship: 'roommate',
    description: 'Your roommate, who never sleeps.',
    pronouns: 'she',
    ...over,
  });

  it('adds someone the outcome met: in the cast from then on, with a standing, and able to text', async () => {
    const { sessionId, storylineId } = await startLife();
    const before = await castOf(storylineId);
    turnFixture((vars, n) => {
      const zebedee = vars.cast.find((c) => c.name === 'Zebedee');
      return n > 0 && zebedee
        ? {
            surfaceKind: 'imessage_notifications',
            clockTime: '9:41',
            notifications: [{ senderCharacterId: shortId(zebedee.characterId), text: 'you home?' }],
          }
        : {};
    });
    let asked = 0;
    outcomeFixture((vars) => {
      expect(vars.mayJoin).toBeGreaterThan(0);
      return asked++ === 0 ? { newPeople: [joiner()] } : {};
    });
    captured.length = 0;
    const first = await beatAndAnswer(sessionId, 1);
    const cast = await castOf(storylineId);
    expect(cast).toHaveLength(before.length + 1);
    const zebedee = cast.find((c) => c.name === 'Zebedee')!;
    expect(zebedee).toMatchObject({ joinedAtAge: first.beat.age, relationship: 'roommate' });
    expect(before.every((c) => c.joinedAtAge === null)).toBe(true);
    // The result says who joined, and what they are to the character.
    expect(first.result.joined).toEqual([
      {
        person: { id: zebedee.personId, name: 'Zebedee', isSelf: false },
        relationship: 'roommate',
      },
    ]);
    expect(await standingOf(zebedee.personId)).toMatchObject({
      closeness: baselineFor('roommate').closeness,
      lifeSeenOn: first.beat.date,
    });
    const joined = only('life_person_joined');
    expect(joined).toHaveLength(1);
    expect(joined[0].event.properties).toEqual({ n: 1 });
    expect(JSON.stringify(captured)).not.toMatch(/zebedee|roommate/i);

    // The next beat's writer has her in the cast, and she can text.
    getFakeGenerator().calls.length = 0;
    const { turn: next } = await (await turn(sessionId)).json();
    expect(turnCalls()[0].prompt).toContain('Zebedee');
    expect(next.surfaces[0].notifications[0].sender).toEqual({
      id: zebedee.personId,
      name: 'Zebedee',
      isSelf: false,
    });
    // And the cast the app reads has her.
    const detail = await (
      await get(storylineRoute as never, `/api/v1/storylines/${storylineId}`, undefined, {
        storylineId,
      })
    ).json();
    expect(JSON.stringify(detail)).toContain(zebedee.personId);
    // Answering again adds no one twice.
    await answer(sessionId, first.beat.id, first.beat.choices[1].id);
    expect(await castOf(storylineId)).toHaveLength(before.length + 1);
  });

  it('holds to two a stage, never a name already in the life, and stops asking at the cap', async () => {
    const { sessionId, storylineId } = await startLife();
    const before = await castOf(storylineId);
    turnFixture(() => ({}));
    const may: number[] = [];
    let n = 0;
    outcomeFixture((vars) => {
      may.push(vars.mayJoin ?? 0);
      n += 1;
      if (n === 1) {
        // One with a name already taken, then three more.
        return {
          newPeople: [
            joiner({ name: before[0].name.toUpperCase() }),
            joiner({ name: 'Zebedee' }),
            joiner({ name: 'Oswin', pronouns: 'he' }),
            joiner({ name: 'Quilla' }),
          ],
        };
      }
      return { newPeople: [joiner({ name: `Extra${n}` })] };
    });
    await beatAndAnswer(sessionId, 1);
    await beatAndAnswer(sessionId, 1);
    const names = (await castOf(storylineId)).map((c) => c.name);
    expect(names.filter((name) => !before.some((c) => c.name === name)).sort()).toEqual([
      'Oswin',
      'Zebedee',
    ]);
    expect(may[0]).toBe(MAX_JOINERS_PER_STAGE);
    expect(may[1]).toBe(0);
    getFakeGenerator().calls.length = 0;
    await beatAndAnswer(sessionId, 1);
    expect(outcomeCalls().at(-1)!.prompt).toContain('Room for new people: none.');

    // A new stage of life has room again.
    await ageTo(sessionId, 19);
    await beatAndAnswer(sessionId, 1);
    expect(may.at(-1)).toBeGreaterThan(0);
  });

  it('never lets a child in the life be romantic: the beat is written again', async () => {
    const { sessionId, storylineId } = await startLife();
    turnFixture(() => ({}));
    outcomeFixture(() => ({
      newPeople: [
        joiner({ name: 'Mirabel', relationship: 'daughter', description: 'Your daughter.' }),
      ],
    }));
    await ageTo(sessionId, 34);
    await beatAndAnswer(sessionId, 1);
    const mila = (await castOf(storylineId)).find((c) => c.name === 'Mirabel')!;
    expect(mila.relationship).toBe('daughter');
    let n = 0;
    turnFixture((vars) => {
      const child = shortId(vars.cast.find((c) => c.name === 'Mirabel')!.characterId);
      return n++ === 0
        ? {
            choices: [
              option('lean in', { romance: 'women', involvesCharacterId: child }),
              option('leave'),
            ],
          }
        : {};
    });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await turn(sessionId);
    expect(res.status).toBe(200);
    expect(n).toBe(2);
    expect(JSON.stringify(await res.json())).not.toContain('lean in');
    // Logged with the reason and ids only, never a word of it.
    const logged = warned.mock.calls.map(([line]) => String(line));
    expect(logged.some((line) => line.includes('"reason":"child_romance"'))).toBe(true);
    expect(logged.join()).not.toMatch(/lean in|Mirabel/);
    warned.mockRestore();
  });
});

describe('closeness fades by the life’s years, never by real time', () => {
  it('fades people the life hasn’t seen, a little a year, family to a higher floor', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    turnFixture(() => ({}));
    outcomeFixture();
    const first = await beatAndAnswer(sessionId, 1);
    expect(first.beat.age).toBe(16);
    const closenessOf = async (person: (typeof cast)[number]) =>
      (await standingOf(person.personId))?.closeness ?? baselineFor(person.relationship).closeness;
    const start = async () =>
      Object.fromEntries(
        await Promise.all(cast.map(async (c) => [c.personId, await closenessOf(c)] as const))
      );
    const at0 = await start();

    // A month on: nothing fades.
    await beatAndAnswer(sessionId, 1);
    expect(await start()).toEqual(at0);

    // Five life-years on, written as one beat: three years past the grace, 3 a year.
    await ageTo(sessionId, 21, 2);
    const later = await beatAndAnswer(sessionId, 1);
    expect(later.beat.age).toBeGreaterThanOrEqual(21);
    let fadedAny = 0;
    for (const person of cast) {
      const standing = await standingOf(person.personId);
      const floor = fadeFloor(person.relationship);
      if (at0[person.personId] <= floor) {
        // Already at or under the floor: never taken lower.
        expect(await closenessOf(person)).toBe(at0[person.personId]);
        continue;
      }
      fadedAny += 1;
      // Five and a bit years unseen, two of them free: three or four years' worth.
      expect([3 * FADE_PER_YEAR, 4 * FADE_PER_YEAR]).toContain(standing!.lifeFaded);
      expect(standing!.closeness).toBe(Math.max(floor, at0[person.personId] - standing!.lifeFaded));
    }
    expect(fadedAny).toBeGreaterThan(0);
    const changes = await db
      .select()
      .from(t.personStandingChanges)
      .where(eq(t.personStandingChanges.turnId, later.beat.id));
    expect(changes).toHaveLength(fadedAny);
    expect(changes.every((c) => c.closenessDelta < 0 && c.source === 'drift')).toBe(true);
    // Run again for the same date, it takes nothing more.
    const mid = await start();
    const row = await sessionRow(sessionId);
    const { fadeLifePeople } = await import('@/lib/services/life/fade.service');
    expect(
      await fadeLifePeople({
        userId: accountA,
        storylineId,
        startedOn: row.lifeStartedOn!,
        date: row.lifeDate!,
        turnId: later.beat.id,
      })
    ).toBe(0);
    expect(await start()).toEqual(mid);

    // Decades unseen: down to the floor and no further, family held higher.
    await ageTo(sessionId, 60);
    await beatAndAnswer(sessionId, 1);
    for (const person of cast) {
      expect(await closenessOf(person)).toBe(
        Math.min(at0[person.personId], fadeFloor(person.relationship))
      );
    }
    expect(FAMILY_FADE_FLOOR).toBeGreaterThan(FADE_FLOOR);
  });

  it('starts over for someone the outcome is about', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    turnFixture(() => ({}));
    outcomeFixture();
    await beatAndAnswer(sessionId, 1);
    await ageTo(sessionId, 22);
    // This outcome is about the first of them.
    outcomeFixture((vars) => ({
      standing: [
        { characterId: handle(vars, 0), closeness: null, line: 'still around', memory: null },
      ],
    }));
    const seen = await beatAndAnswer(sessionId, 1);
    const [near, far] = [await standingOf(cast[0].personId), await standingOf(cast[1].personId)];
    expect(near).toMatchObject({ lifeSeenOn: seen.beat.date, lifeFaded: 0 });
    expect(far!.lifeFaded).toBeGreaterThan(0);
    expect(far!.lifeSeenOn).not.toBe(seen.beat.date);
    // The next year, only the one not seen fades further.
    outcomeFixture();
    await ageTo(sessionId, 26);
    await beatAndAnswer(sessionId, 1);
    expect((await standingOf(cast[0].personId))!.lifeFaded).toBeLessThan(
      (await standingOf(cast[1].personId))!.lifeFaded
    );
  });
});

describe('leftovers from the last unit', () => {
  it('takes back only its own attempt: one that outlived its lease leaves the next one’s alone', async () => {
    const { sessionId } = await startLife();
    const { turn: beat } = await (await turn(sessionId)).json();
    const first = await sessionWriter.startConsequenceAttempt(db, beat.id);
    expect(first).toBeInstanceOf(Date);
    // Held: nobody else may start.
    expect(await sessionWriter.startConsequenceAttempt(db, beat.id)).toBeNull();
    // The first outlives its lease, and a second attempt starts.
    await db
      .update(t.storyTurns)
      .set({ consequencesStartedAt: new Date(first!.getTime() - 60 * 60_000) })
      .where(eq(t.storyTurns.id, beat.id));
    const second = await sessionWriter.startConsequenceAttempt(db, beat.id);
    expect(second).toBeInstanceOf(Date);

    // The first comes back late and takes its attempt back: nothing changes.
    await sessionWriter.takeBackConsequenceAttempt(db, beat.id, first!);
    let [row] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, beat.id));
    expect(row.consequenceAttempts).toBe(2);
    expect(row.consequencesStartedAt).toEqual(second);
    expect(await sessionWriter.startConsequenceAttempt(db, beat.id)).toBeNull();

    // The second takes back its own: the count goes down and the lease is free.
    await sessionWriter.takeBackConsequenceAttempt(db, beat.id, second!);
    [row] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, beat.id));
    expect(row.consequenceAttempts).toBe(1);
    expect(row.consequencesStartedAt).toBeNull();
  });

  it('answers not found for a life’s person to an app under the gate, and as before for anyone else', async () => {
    const { storylineId } = await startLife();
    const cast = await castOf(storylineId);
    const person = (id: string, options?: Options) =>
      get(personRoute as never, `/api/v1/people/${id}`, options, { personId: id });
    expect((await person(cast[0].personId)).status).toBe(200);
    for (const build of [UNDER_GATE, OLD_BUILD, null]) {
      const res = await person(cast[0].personId, { build });
      expect(res.status).toBe(404);
      expect(JSON.stringify(await res.json())).not.toContain(cast[0].name);
    }
    // The same answer as for someone who was never theirs.
    const [unknown, hidden] = await Promise.all([
      (await person('00000000-0000-4000-8000-000000000000', { build: UNDER_GATE })).json(),
      (await person(cast[0].personId, { build: UNDER_GATE })).json(),
    ]);
    expect(hidden.error.code).toBe(unknown.error.code);
    // The player's own person is theirs in every build.
    const [self] = await db
      .select()
      .from(t.persons)
      .where(and(eq(t.persons.userId, accountA), eq(t.persons.isSelf, true)));
    expect((await person(self.id, { build: UNDER_GATE })).status).toBe(200);
    // And someone who is in a story as well is answered as before.
    const [story] = await db
      .insert(t.storylines)
      .values({ userId: accountA, title: 'the wedding', sourceSurface: 'imessage' })
      .returning({ id: t.storylines.id });
    await db.insert(t.characters).values({ storylineId: story.id, personId: cast[1].personId });
    expect((await person(cast[1].personId, { build: UNDER_GATE })).status).toBe(200);
  });
});

describe('everything new is checked before it is kept', () => {
  const marker = LIFE_CHECK_MARKERS.sexual;
  /** Each new place a beat can carry words, with the marker in it. */
  const spoiledBeats: Array<[string, (vars: LifeTurnVars) => Partial<LifeTurnOutput>]> = [
    [
      'a fork’s hint',
      () => ({
        choices: [
          option('a', { hint: `fun ${marker}`, fact: 'you did a' }),
          option('b', { hint: 'safe', fact: 'you did b' }),
        ],
      }),
    ],
    [
      'a fork’s fact',
      () => ({
        choices: [
          option('a', { hint: 'fun', fact: `you did a ${marker}` }),
          option('b', { hint: 'safe', fact: 'you did b' }),
        ],
      }),
    ],
    [
      'a group’s name',
      (vars) => ({
        surfaceKind: 'group_messages',
        clockTime: '9:41',
        groupName: `the house ${marker}`,
        groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1)],
        notifications: [
          { senderCharacterId: handle(vars, 0), text: 'hi' },
          { senderCharacterId: handle(vars, 1), text: 'hey' },
        ],
      }),
    ],
    [
      'a group message',
      (vars) => ({
        surfaceKind: 'group_messages',
        clockTime: '9:41',
        groupName: 'the house',
        groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1)],
        notifications: [
          { senderCharacterId: handle(vars, 0), text: `hi ${marker}` },
          { senderCharacterId: handle(vars, 1), text: 'hey' },
        ],
      }),
    ],
    [
      'an email’s subject',
      () => ({
        surfaceKind: 'email',
        emailFrom: 'the school',
        emailSubject: `news ${marker}`,
        emailBody: 'Hello.',
      }),
    ],
    [
      'an email’s body',
      () => ({
        surfaceKind: 'email',
        emailFrom: 'the school',
        emailSubject: 'news',
        emailBody: `Hello. ${marker}`,
      }),
    ],
    [
      'a bank note',
      (vars) => ({
        surfaceKind: 'bank_transaction',
        bankKind: 'received',
        bankCharacterId: handle(vars),
        bankAmount: 20,
        bankNote: `gas ${marker}`,
      }),
    ],
    [
      'an invite’s title',
      (vars) => ({
        surfaceKind: 'calendar_invite',
        inviteFromCharacterId: handle(vars),
        inviteTitle: `dinner ${marker}`,
        inviteDay: 'tomorrow',
        inviteTime: '19:00',
      }),
    ],
  ];

  it.each(spoiledBeats)(
    'throws away a beat for %s, at 16, and writes it again',
    async (_what, spoil) => {
      const { sessionId } = await startLife();
      let n = 0;
      turnFixture((vars) => (n++ === 0 ? spoil(vars) : {}));
      const res = await turn(sessionId);
      expect(res.status).toBe(200);
      expect(n).toBe(2);
      const body = await res.json();
      expect(JSON.stringify(body)).not.toContain(marker);
      expect(body.energy.remaining).toBe(19);
      const stored = JSON.stringify([
        await turnsOf(sessionId),
        await db.select().from(t.turnSurfaces),
        await db.select().from(t.turnChoices),
        (await sessionRow(sessionId)).lifeGroups,
      ]);
      expect(stored).not.toContain(marker);
    }
  );

  it('keeps the twist out of every new place until it is revealed', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    const said = leak(sheet);
    const places: Array<(vars: LifeTurnVars) => Partial<LifeTurnOutput>> = [
      () => ({
        choices: [
          option('a', { hint: said, fact: 'you did a' }),
          option('b', { hint: 'safe', fact: 'you did b' }),
        ],
      }),
      (vars) => ({
        surfaceKind: 'group_messages',
        clockTime: '9:41',
        groupName: said,
        groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1)],
        notifications: [
          { senderCharacterId: handle(vars, 0), text: 'hi' },
          { senderCharacterId: handle(vars, 1), text: 'hey' },
        ],
      }),
      () => ({
        surfaceKind: 'email',
        emailFrom: 'the school',
        emailSubject: 'news',
        emailBody: said,
      }),
      (vars) => ({
        surfaceKind: 'bank_transaction',
        bankKind: 'received',
        bankCharacterId: handle(vars),
        bankAmount: 20,
        bankNote: said,
      }),
      (vars) => ({
        surfaceKind: 'calendar_invite',
        inviteFromCharacterId: handle(vars),
        inviteTitle: said,
        inviteDay: 'tomorrow',
        inviteTime: '19:00',
      }),
    ];
    outcomeFixture();
    for (const place of places) {
      let n = 0;
      turnFixture((vars) => (n++ === 0 ? place(vars) : {}));
      const res = await turn(sessionId);
      expect(res.status).toBe(200);
      expect(n).toBe(2);
      const { turn: beat } = await res.json();
      expect(leaksTwist(twistTells(sheet), [JSON.stringify(beat)])).toBe(false);
      await answer(sessionId, beat.id, beat.choices[1].id);
    }
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
  });

  it('checks who an outcome brings in: a name or description that fails is written again, one that says the twist is dropped', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    turnFixture(() => ({}));
    let n = 0;
    outcomeFixture(() =>
      n++ === 0
        ? {
            newPeople: [
              {
                name: 'Zebedee',
                relationship: 'roommate',
                description: `Your roommate. ${marker}`,
                pronouns: 'she',
              },
            ],
          }
        : {
            newPeople: [
              {
                name: 'Zebedee',
                relationship: 'roommate',
                description: 'Your roommate.',
                pronouns: 'she',
              },
            ],
          }
    );
    await beatAndAnswer(sessionId, 1);
    expect(n).toBe(2);
    const stored = JSON.stringify([
      await db.select().from(t.characters),
      await db.select().from(t.persons),
    ]);
    expect(stored).not.toContain(marker);
    expect((await castOf(storylineId)).map((c) => c.name)).toContain('Zebedee');

    // A description that says the twist: the person still joins, without it.
    outcomeFixture(() => ({
      newPeople: [
        { name: 'Oswin', relationship: 'coworker', description: leak(sheet), pronouns: 'he' },
      ],
    }));
    await beatAndAnswer(sessionId, 1);
    const [oswin] = await db
      .select({ description: t.characters.description })
      .from(t.characters)
      .innerJoin(t.persons, eq(t.persons.id, t.characters.personId))
      .where(and(eq(t.persons.userId, accountA), eq(t.persons.name, 'Oswin')));
    expect(oswin).toBeDefined();
    expect(leaksTwist(twistTells(sheet), [oswin.description ?? ''])).toBe(false);
  });
});
