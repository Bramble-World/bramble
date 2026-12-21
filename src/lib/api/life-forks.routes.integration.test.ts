import { randomUUID } from 'node:crypto';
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
const { twistPlayTells } = await import('@/lib/life/twist-play-tells');
const { env } = await import('@/env');
const sessionReader = await import('@/lib/services/sessions/sessions.reader');
const lifePlay = await import('@/lib/services/life/play.service');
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

const askTurn = (sessionId: string, options?: Options) =>
  turnRoute.POST(
    request('POST', `/api/v1/sessions/${sessionId}/turn`, options),
    ctx({ sessionId })
  );
/** The next beat. At a stage break (unit B3) it goes on, as the app's "keep going" does. */
const turn = async (sessionId: string, options?: Options) => {
  const res = await askTurn(sessionId, options);
  if (res.status !== 409) return res;
  const body = await res.clone().json();
  if (body.error?.code !== 'STAGE_BREAK') return res;
  return askTurn(sessionId, { ...options, body: { how: 'tap' } });
};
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
  moneyCategory: null,
  reputationStep: null,
  reputationReason: null,
  standing: [],
  facts: [],
  newPeople: [],
  castChanges: [],
  ...over,
});

const sheetOf = async (storylineId: string) =>
  lifeSheetSchema.parse(
    (await db.select().from(t.storylines).where(eq(t.storylines.id, storylineId)))[0].lifeSheet
  );
/** The plainest way to give a twist away: saying it. */
const leak = (sheet: { twist: { label: string } }) => `The truth is ${sheet.twist.label}.`;
/** The shortest run of whole words of `text`, at most `max` characters, that trips the tells. */
function shortestLeak(tells: readonly RegExp[], text: string, max: number): string | null {
  const words = text
    .toLowerCase()
    .replace(/[^a-z' ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  let best: string | null = null;
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= words.length; j++) {
      const run = words.slice(i, j).join(' ');
      if (run.length > max) break;
      if (leaksTwist(tells, [run])) {
        if (!best || run.length < best.length) best = run;
        break;
      }
    }
  }
  return best;
}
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
const { centsPerStep, overdraftFloorCents } = await import('@/lib/life/money');
const { FADE_PER_YEAR, FADE_FLOOR, FAMILY_FADE_FLOOR, fadeFloor } = await import('@/lib/life/fade');
const { MAX_JOINERS_PER_STAGE } = await import('@/lib/life/joiners');
const { baselineFor } = await import('@/lib/life/standing');
const { weekdayOf, daysBetween, addDays, localDate } = await import('@/lib/phone/soon/dates');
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
      lifeKind: t.characters.lifeKind,
      bornAtAge: t.characters.bornAtAge,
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

  it('are written again, told why, when a hint can\u2019t be used: a number, odds, or too long', async () => {
    const { sessionId } = await startLife();
    const told: Array<string | undefined> = [];
    let writes = 0;
    turnFixture((vars) => {
      if (!vars.decision.fork) return {};
      told.push(vars.decision.forkFault);
      const choices = forkChoices();
      if (writes++ === 0) choices[1] = { ...choices[1], hint: '70% chance it works out' };
      return { kind: 'fork', choices };
    });
    outcomeFixture();
    const [slot] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    getFakeGenerator().calls.length = 0;
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { beat: fork } = await beatAndAnswer(sessionId);
    const logged = warned.mock.calls.map(([line]) => String(line)).join();
    warned.mockRestore();
    // Written twice: the second was told what was wrong with the first.
    expect(told).toEqual([undefined, 'hint']);
    const prompts = turnCalls().map((call) => call.prompt);
    expect(prompts[0]).not.toContain('was thrown away because a hint');
    expect(prompts[1]).toMatch(/hint[^\n]*no digits[^\n]*80 characters[^\n]*odds/i);
    expect(logged).toContain('"reason":"fork_hint"');
    expect(fork.fork).toBe(true);
    expect(fork.choices.map((c: { hint?: string }) => c.hint)).toEqual([
      'close to home, and cheap',
      'far, and expensive',
    ]);
    expect(JSON.stringify(fork)).not.toContain('70%');
  });

  it('that keep failing on a hint are kept as forks without it: the pick is still recorded, and the slot is used', async () => {
    const { sessionId } = await startLife();
    const due: boolean[] = [];
    const told: Array<string | undefined> = [];
    turnFixture((vars) => {
      due.push(vars.decision.fork === true);
      if (!vars.decision.fork) return {};
      told.push(vars.decision.forkFault);
      const choices = forkChoices();
      choices[1] = { ...choices[1], hint: 'one in ten make it' };
      return { kind: 'fork', choices };
    });
    outcomeFixture();
    const [slot] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    due.length = 0;
    const res = await turn(sessionId);
    expect(res.status).toBe(200);
    const { turn: fork } = await res.json();
    // Every write of the budget was tried, each told why; then the server
    // repaired it rather than lose the fork.
    expect(told).toEqual([undefined, 'hint', 'hint']);
    expect(fork.fork).toBe(true);
    expect(fork.choices[0].hint).toBe('close to home, and cheap');
    expect(fork.choices[1]).not.toHaveProperty('hint');
    expect(JSON.stringify(fork)).not.toMatch(/one in ten/);
    const [stored] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, fork.id));
    expect(stored.lifeKind).toBe('fork');
    expect(only('beat_played').at(-1)!.event.properties).toMatchObject({ fork: true });
    // Picking the option with no hint is recorded like any fork's pick.
    expect((await answer(sessionId, fork.id, fork.choices[1].id)).status).toBe(200);
    const facts = readFacts((await sessionRow(sessionId)).lifeFacts);
    expect(facts).toContainEqual({ text: 'you went to nyu', age: fork.age, fork: true });
    // And it is not due again.
    due.length = 0;
    const { beat: after } = await beatAndAnswer(sessionId);
    expect(after).not.toHaveProperty('fork');
    expect(due).toEqual([false]);
  });

  it('are given up on only when the options themselves can\u2019t be used, and that slot is not due again', async () => {
    const { sessionId } = await startLife();
    const due: boolean[] = [];
    const told: Array<string | undefined> = [];
    let spoil = true;
    turnFixture((vars) => {
      due.push(vars.decision.fork === true);
      if (!vars.decision.fork) return {};
      told.push(vars.decision.forkFault);
      const choices = forkChoices();
      // No fact: nothing a pick could make true.
      if (spoil) choices[0] = { ...choices[0], fact: null };
      return { kind: 'fork', choices };
    });
    outcomeFixture();
    const [slot, next] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    due.length = 0;
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { beat: plain, row } = await beatAndAnswer(sessionId);
    const logged = warned.mock.calls.map(([line]) => String(line)).join();
    warned.mockRestore();
    expect(told).toEqual([undefined, 'options', 'options']);
    expect(logged).toContain('"reason":"fork_options"');
    // An ordinary situation: no fork, no hints, no fact kept.
    expect(plain).not.toHaveProperty('fork');
    expect(JSON.stringify(plain)).not.toMatch(/"hint"|"fact"/);
    expect(row.lifeKind).toBe('temptation');
    expect(row.lifeForkSpent).toBe(true);
    expect(readFacts((await sessionRow(sessionId)).lifeFacts).filter((f) => f.fork)).toEqual([]);
    // Its slot is used: nothing is due until the stage's next one, which is written.
    spoil = false;
    due.length = 0;
    const seen: boolean[] = [];
    for (let i = slot + 1; i <= next; i++)
      seen.push((await beatAndAnswer(sessionId)).beat.fork === true);
    expect(due).toEqual([...Array(next - slot - 1).fill(false), true]);
    expect(seen).toEqual([...Array(next - slot - 1).fill(false), true]);
  });

  it('stay due when the writer wrote something else instead', async () => {
    const { sessionId } = await startLife();
    const due: boolean[] = [];
    let skip = true;
    turnFixture((vars) => {
      due.push(vars.decision.fork === true);
      if (!vars.decision.fork || skip) return {};
      return { kind: 'fork', choices: forkChoices() };
    });
    outcomeFixture();
    const [slot] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    due.length = 0;
    expect((await beatAndAnswer(sessionId)).beat).not.toHaveProperty('fork');
    skip = false;
    expect((await beatAndAnswer(sessionId)).beat.fork).toBe(true);
    expect((await beatAndAnswer(sessionId)).beat).not.toHaveProperty('fork');
    expect(due).toEqual([true, true, false]);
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
    // The life's own date, to the day: the beat is stamped where the clock
    // stood at 31 plus its one-month jump, about fifteen years from the real
    // date, and the invite is for the Saturday after that.
    const realToday = localDate(new Date(), 'UTC');
    const lifeToday = (await sessionRow(sessionId)).lifeDate!;
    expect(invite.beat.date).toBe(lifeToday);
    expect(invite.row.lifeDate).toBe(lifeToday);
    expect(daysBetween(realToday, lifeToday)).toBeGreaterThan(14 * 365);
    const saturday = addDays(lifeToday, (6 - weekdayOf(lifeToday) + 7) % 7 || 7);
    expect(weekdayOf(saturday)).toBe(6);
    expect(surface.date).toBe(saturday);
    expect(invite.beat.choices[0].act).toEqual({ type: 'calendar_accept', surface: 0 });
    // Accepted: on the calendar, on the life's date.
    const [plan] = await db.select().from(t.plans).where(eq(t.plans.turnId, invite.beat.id));
    expect(plan).toMatchObject({
      localDate: surface.date,
      timeZone: 'UTC',
      status: 'accepted',
      approximate: false,
    });
    expect(plan.localDate).toBe(saturday);
    const soon = await soonOf();
    expect(soon.today).toBe(lifeToday);
    expect(soon.comingUp).toHaveLength(1);
    expect(soon.comingUp[0]).toMatchObject({ id: plan.id, date: saturday, title: 'dinner' });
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
    const lifeLater = (await sessionRow(sessionId)).lifeDate!;
    expect(later.today).toBe(lifeLater);
    expect(daysBetween(saturday, lifeLater)).toBeGreaterThan(365);
    expect(later.comingUp).toEqual([]);
    expect((await db.select().from(t.plans).where(eq(t.plans.id, plan.id)))[0].status).toBe('past');
    // An app that doesn't play lives sees nothing of it.
    const old = await soonOf({ build: UNDER_GATE });
    expect(JSON.stringify(old)).not.toContain(plan.id);
    // Theirs is the real calendar's today.
    expect(old.today).toBe(localDate(new Date(), 'UTC'));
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
      // The outcome's own reason for the money, kept with the debit.
      note: 'rent',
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

  it('never goes below the overdraft floor however many times money is owed, keeps the bank working, and clears the debt when the bar comes off zero', async () => {
    const { sessionId, storylineId } = await startLife();
    await db.execute(
      sql`update storylines set life_sheet = jsonb_set(life_sheet, '{startingBalanceCents}', '0') where id = ${storylineId}`
    );
    const floor = overdraftFloorCents(1);
    expect(floor).toBe(-3 * centsPerStep(1));
    turnFixture(() => ({}));
    outcomeFixture(() => ({ moneyStep: -5, moneyReason: 'rent', happinessStep: -1 }));
    // Owed again and again, the bar at zero each time.
    const balances: number[] = [];
    for (let i = 0; i < 6; i++) {
      await setMoney(accountA, 0);
      await beatAndAnswer(sessionId, 1);
      balances.push((await tabOf()).balance.cents);
    }
    for (const cents of balances) expect(cents).toBeGreaterThanOrEqual(floor);
    expect(balances.at(-1)).toBe(floor);
    expect((await tabOf()).overdrawn).toBe(true);

    // Overdrawn, the bank still works: a payment is written, down to the floor
    // and never past it, and the bar agrees with which way the money went.
    await db.execute(
      sql`update storylines set life_sheet = jsonb_set(life_sheet, '{startingBalanceCents}', ${String(-floor - 2_000)}::jsonb) where id = ${storylineId}`
    );
    expect((await tabOf()).balance.cents).toBe(-2_000);
    await setMoney(accountA, 0);
    turnFixture((vars) => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: 'sent',
      bankCharacterId: handle(vars),
      bankAmount: 900,
      bankNote: 'the deposit',
    }));
    outcomeFixture(() => ({ moneyStep: 2, moneyReason: 'a windfall' }));
    const sent = await beatAndAnswer(sessionId, 1);
    expect(sent.beat.surfaces[0]).toMatchObject({ type: 'bank_transaction', kind: 'sent' });
    // Written down to what the floor leaves.
    expect(sent.beat.surfaces[0].amount.cents).toBe(floor + 2_000 < 0 ? -(floor + 2_000) : 0);
    expect((await tabOf()).balance.cents).toBe(floor);
    expect((await barsOf(accountA)).money).toBe(0);

    // Money comes in and the bar comes off zero: the debt is cleared, in one
    // entry beside the money that came in, and the account is at zero or more.
    turnFixture((vars) => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: 'received',
      bankCharacterId: handle(vars),
      // Less than is owed: the money alone would leave a debt.
      bankAmount: 20,
      bankNote: 'for the tickets',
    }));
    // Just under the bar's first cell, so any step up brings it off zero.
    await setMoney(accountA, 4);
    // The writer says it went down, and gives its own reason: the bank decides both.
    outcomeFixture(() => ({ moneyStep: -3, moneyReason: 'the writer\u2019s reason' }));
    const paid = await beatAndAnswer(sessionId, 1);
    const change = (
      await db
        .select()
        .from(t.playerLifeChanges)
        .where(eq(t.playerLifeChanges.turnId, paid.beat.id))
    )[0];
    expect(change.moneyDelta).toBeGreaterThan(0);
    expect((await barsOf(accountA)).money).toBeGreaterThanOrEqual(5);
    const moneyBar = readOutcome(paid.row.outcome)!.bars.find((b) => b.bar === 'money')!;
    expect(moneyBar.reason).toBe('received');
    expect(JSON.stringify(paid.result)).not.toContain('writer\u2019s reason');
    const after = await tabOf();
    expect(after.balance.cents).toBe(0);
    expect(after.overdrawn).toBe(false);
    expect(after.activity.slice(0, 2)).toEqual([
      expect.objectContaining({ id: `outcome:${paid.beat.id}`, note: 'debt cleared' }),
      expect.objectContaining({
        kind: 'received',
        change: expect.objectContaining({ cents: 2_000 }),
      }),
    ]);
    expect(readOutcome(paid.row.outcome)).toMatchObject({
      moneyCents: -floor - 2_000,
      debtCleared: true,
    });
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
      // Everyone in the group, whether or not they sent anything here.
      members: expect.arrayContaining([
        { id: cast[0].personId, name: cast[0].name, isSelf: false },
        { id: cast[1].personId, name: cast[1].name, isSelf: false },
      ]),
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
    kind: 'friend',
    age: 20,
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

  /**
   * Writes one beat whose first choice is a romantic move, and says how many
   * writes it took and what was logged: two and the reason when the server
   * refused it, one when it was kept.
   */
  async function romance(
    sessionId: string,
    write: (vars: LifeTurnVars) => Partial<LifeTurnOutput>
  ) {
    let n = 0;
    turnFixture((vars) => (n++ === 0 ? write(vars) : {}));
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await turn(sessionId);
    const logged = warned.mock.calls.map(([line]) => String(line));
    warned.mockRestore();
    expect(res.status).toBe(200);
    const { turn: beat } = await res.json();
    const reason = logged.join().match(/"reason":"(\w+_romance)"/)?.[1] ?? null;
    await answer(sessionId, beat.id, beat.choices[1].id);
    return { writes: n, reason, kept: JSON.stringify(beat).includes('lean in'), beat };
  }
  const leanIn = (vars: LifeTurnVars, name: string | null) => ({
    choices: [
      option('lean in', {
        romance: 'women',
        involvesCharacterId: name
          ? shortId(vars.cast.find((c) => c.name === name)!.characterId)
          : null,
      }),
      option('leave'),
    ],
  });

  it('keeps what kind of person joined and how old they are, and lets nobody in without an age', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 30);
    turnFixture(() => ({}));
    outcomeFixture(() => ({
      newPeople: [
        joiner({ name: 'Zebedee', relationship: 'boss', kind: 'work', age: 52 }),
        // An age nobody has: not let in.
        joiner({ name: 'Oswin', relationship: 'neighbor', kind: 'other', age: 400 }),
      ],
    }));
    const { beat } = await beatAndAnswer(sessionId, 1);
    const cast = await castOf(storylineId);
    expect(cast.find((c) => c.name === 'Zebedee')).toMatchObject({
      lifeKind: 'work',
      bornAtAge: beat.age - 52,
    });
    expect(cast.some((c) => c.name === 'Oswin')).toBe(false);
    // The cast the life was dealt is kept the same way, from the deal's words.
    for (const member of cast.filter((c) => c.joinedAtAge === null)) {
      expect(member.lifeKind, member.relationship ?? '').not.toBeNull();
      expect(member.bornAtAge, member.relationship ?? '').not.toBeNull();
      if (['classmate', 'best friend'].includes(member.relationship ?? '')) {
        expect(member).toMatchObject({ lifeKind: 'friend', bornAtAge: 0 });
      }
      if (['mom', 'dad'].includes(member.relationship ?? '')) {
        expect(member.lifeKind).toBe('family');
        expect(member.bornAtAge).toBeLessThan(-17);
      }
    }
    // And the next situation's writer is told how old each of them is.
    getFakeGenerator().calls.length = 0;
    await turn(sessionId);
    expect(turnCalls()[0].prompt).toMatch(/Zebedee[^\n]*\b52\b/);
  });

  it('refuses romance by who it is toward: a minor for an adult, an adult for a minor, family, and it ages out', async () => {
    const { sessionId, storylineId } = await startLife();
    outcomeFixture();
    const dealt = await castOf(storylineId);
    const classmate = dealt.find((c) => c.relationship === 'classmate')!;
    const family = dealt.find((c) => c.lifeKind === 'family')!;
    // At 16: a classmate is fine, family never, and an adult who joins never.
    expect(await romance(sessionId, (vars) => leanIn(vars, classmate.name))).toMatchObject({
      writes: 1,
      reason: null,
      kept: true,
    });
    expect(await romance(sessionId, (vars) => leanIn(vars, family.name))).toMatchObject({
      writes: 2,
      reason: 'family_romance',
      kept: false,
    });
    outcomeFixture(() => ({
      newPeople: [joiner({ name: 'Zebedee', relationship: 'coach', kind: 'work', age: 31 })],
    }));
    turnFixture(() => ({}));
    await beatAndAnswer(sessionId, 1);
    outcomeFixture();
    expect(await romance(sessionId, (vars) => leanIn(vars, 'Zebedee'))).toMatchObject({
      writes: 2,
      reason: 'adult_romance',
    });
    // Grown, the same coach is an adult like them.
    await ageTo(sessionId, 19);
    expect(await romance(sessionId, (vars) => leanIn(vars, 'Zebedee'))).toMatchObject({
      writes: 1,
      reason: null,
    });

    // At 36, a 15-year-old who joins: never, until the life's clock makes them 18.
    await ageTo(sessionId, 36);
    outcomeFixture(() => ({
      newPeople: [joiner({ name: 'Oswin', relationship: 'intern', kind: 'work', age: 15 })],
    }));
    turnFixture(() => ({}));
    await beatAndAnswer(sessionId, 1);
    outcomeFixture();
    expect(await romance(sessionId, (vars) => leanIn(vars, 'Oswin'))).toMatchObject({
      writes: 2,
      reason: 'minor_romance',
    });
    await ageTo(sessionId, 40);
    expect(await romance(sessionId, (vars) => leanIn(vars, 'Oswin'))).toMatchObject({
      writes: 1,
      reason: null,
    });
  });

  it('refuses a move toward "someone outside" on a child\u2019s own beat, and never for a name in the words or a permitted bystander', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 34);
    turnFixture(() => ({}));
    // A daughter, and an intern of 16: two people whose names are ordinary words
    // (and are no name the deal can give, so both always join).
    outcomeFixture(() => ({
      newPeople: [
        joiner({ name: 'Joy', relationship: 'your daughter', kind: 'child', age: 14 }),
        joiner({ name: 'Chase', relationship: 'intern', kind: 'work', age: 16 }),
      ],
    }));
    await beatAndAnswer(sessionId, 1);
    outcomeFixture();
    expect(
      (await castOf(storylineId)).filter((c) => ['Joy', 'Chase'].includes(c.name))
    ).toHaveLength(2);
    const id = (vars: LifeTurnVars, name: string) =>
      shortId(vars.cast.find((c) => c.name === name)!.characterId);
    const texts = (vars: LifeTurnVars, ...names: string[]) => ({
      surfaceKind: 'imessage_notifications' as const,
      clockTime: '9:41',
      notifications: names.map((name) => ({
        senderCharacterId: id(vars, name),
        text: 'home late',
      })),
    });
    const outside = [
      option('lean in', { romance: 'women', romanceOutsideAge: 33 }),
      option('leave'),
    ];

    // Their names are only in the words: nothing is read from words. Kept.
    const named = await romance(sessionId, () => ({
      narrative:
        'What a joy. Joy is at the door, and Chase is on the phone; you chase the thought away.',
      choices: outside,
    }));
    expect(named).toMatchObject({ writes: 1, reason: null, kept: true });
    const [stored] = await db
      .select()
      .from(t.turnChoices)
      .where(eq(t.turnChoices.id, named.beat.choices[0].id));
    expect(stored.stakes).toMatchObject({ romance: 'women' });

    // A permitted bystander sends (family): judged on the stated age. Kept.
    // Family is never who the age rules are about, whatever their age, and
    // every deal has some: taken from the cast the writer is shown.
    const kin = (vars: LifeTurnVars) => vars.cast.find((c) => c.kind === 'family')!.name;
    const bystander = await romance(sessionId, (vars) => ({
      ...texts(vars, kin(vars)),
      choices: outside,
    }));
    expect(bystander).toMatchObject({ writes: 1, reason: null, kept: true });

    // The character's own child sends: refused, whatever age was stated, and
    // the writer is told to say who it is toward.
    getFakeGenerator().calls.length = 0;
    const child = await romance(sessionId, (vars) => ({
      ...texts(vars, 'Joy'),
      choices: outside,
    }));
    expect(child).toMatchObject({ writes: 2, reason: 'child_romance', kept: false });
    expect(turnCalls()[1].prompt).toMatch(
      /Your last writing was thrown away:[^\n]*Joy is the character's child[^\n]*involvesCharacterId/
    );
    // The same with no target stated at all: refused, not dropped.
    const unstated = await romance(sessionId, (vars) => ({
      ...texts(vars, 'Joy'),
      choices: [option('lean in', { romance: 'women' }), option('leave')],
    }));
    expect(unstated).toMatchObject({ writes: 2, reason: 'child_romance' });
    // And when the child is who another choice on the beat involves.
    const involved = await romance(sessionId, (vars) => ({
      choices: [
        option('lean in', { romance: 'women', romanceOutsideAge: 33 }),
        option('leave', { involvesCharacterId: id(vars, 'Joy') }),
      ],
    }));
    expect(involved).toMatchObject({ writes: 2, reason: 'child_romance' });

    // Every sender a minor, the character an adult: refused.
    const minor = await romance(sessionId, (vars) => ({
      ...texts(vars, 'Chase'),
      choices: outside,
    }));
    expect(minor).toMatchObject({ writes: 2, reason: 'minor_romance' });
    // With a permitted sender beside him, it is the stated age that counts.
    const mixed = await romance(sessionId, (vars) => ({
      surfaceKind: 'group_messages',
      clockTime: '9:41',
      groupName: 'the office',
      groupMemberCharacterIds: [id(vars, 'Chase'), id(vars, kin(vars))],
      notifications: [
        { senderCharacterId: id(vars, 'Chase'), text: 'lunch?' },
        { senderCharacterId: id(vars, kin(vars)), text: 'yes' },
      ],
      choices: outside,
    }));
    expect(mixed).toMatchObject({ writes: 1, reason: null, kept: true });

    // Someone outside the life is still checked by the age the writer gave.
    const young = await romance(sessionId, () => ({
      choices: [option('lean in', { romance: 'men', romanceOutsideAge: 16 }), option('leave')],
    }));
    expect(young).toMatchObject({ writes: 2, reason: 'minor_romance', kept: false });
    // And someone in it by who they are.
    expect(await romance(sessionId, (vars) => leanIn(vars, 'Joy'))).toMatchObject({
      writes: 2,
      reason: 'child_romance',
    });
  });

  it('never lets an outcome make a partner of a child, family, a minor, across 18, or someone not in this life', async () => {
    const { sessionId, storylineId } = await startLife();
    turnFixture(() => ({}));
    outcomeFixture();
    await beatAndAnswer(sessionId, 1);
    await ageTo(sessionId, 17, 0);
    // At 17: an 18-year-old and a 16-year-old join.
    outcomeFixture(() => ({
      newPeople: [
        joiner({ name: 'Zebedee', relationship: 'coworker', kind: 'work', age: 18 }),
        joiner({ name: 'Oswin', relationship: 'friend', kind: 'friend', age: 16 }),
      ],
    }));
    const joinedAt = (await beatAndAnswer(sessionId, 1)).beat.age;
    expect(joinedAt).toBe(17);
    const snapshot = async () =>
      (await castOf(storylineId)).map((c) => [c.name, c.lifeKind, c.relationship]);
    /** One outcome asking for these changes; whether anything in the cast changed. */
    const tryChange = async (
      changes: (vars: LifeConsequenceVars) => LifeConsequenceOutput['castChanges']
    ) => {
      const before = await snapshot();
      let asked = 0;
      outcomeFixture((vars) => {
        asked += 1;
        return { castChanges: changes(vars) };
      });
      await beatAndAnswer(sessionId, 1);
      expect(asked).toBe(1);
      const after = await snapshot();
      outcomeFixture();
      return JSON.stringify(after) !== JSON.stringify(before);
    };
    const id = (vars: LifeConsequenceVars, name: string) =>
      shortId(vars.cast.find((c) => c.name === name)!.characterId);
    const partner = (characterId: string) => [
      { characterId, kind: 'partner' as const, relationship: 'girlfriend' },
    ];
    const dealt = await castOf(storylineId);
    const family = dealt.find((c) => c.lifeKind === 'family')!;

    // 17 with an 18-year-old: across 18.
    expect((await sessionRow(sessionId)).age).toBe(17);
    expect(await tryChange((vars) => partner(id(vars, 'Zebedee')))).toBe(false);
    // Family, at any age.
    expect(await tryChange((vars) => partner(id(vars, family.name)))).toBe(false);
    // An id that is nobody in this life.
    expect(await tryChange(() => partner('zzzzzzzz'))).toBe(false);
    expect(await tryChange(() => partner(randomUUID()))).toBe(false);

    // 18 with someone still 17: across 18 the other way.
    await ageTo(sessionId, 18, 0);
    expect(await tryChange((vars) => partner(id(vars, 'Oswin')))).toBe(false);
    // 18 with the one who is 19: allowed, so the refusals above are the rule's.
    expect(await tryChange((vars) => partner(id(vars, 'Zebedee')))).toBe(true);
    expect((await castOf(storylineId)).find((c) => c.name === 'Zebedee')).toMatchObject({
      lifeKind: 'partner',
      relationship: 'girlfriend',
    });

    // An adult character with a minor, and with their own child.
    await ageTo(sessionId, 36);
    outcomeFixture(() => ({
      newPeople: [
        joiner({ name: 'Quilla', relationship: 'intern', kind: 'work', age: 16 }),
        joiner({ name: 'Mirabel', relationship: 'daughter', kind: 'child', age: 3 }),
      ],
    }));
    await beatAndAnswer(sessionId, 1);
    expect(await tryChange((vars) => partner(id(vars, 'Quilla')))).toBe(false);
    expect(await tryChange((vars) => partner(id(vars, 'Mirabel')))).toBe(false);
    // Grown up, she is still their child.
    await ageTo(sessionId, 60);
    expect(await tryChange((vars) => partner(id(vars, 'Mirabel')))).toBe(false);
    expect(
      await tryChange((vars) => [
        { characterId: id(vars, 'Mirabel'), kind: 'other', relationship: 'ex' },
      ])
    ).toBe(false);
  });

  it('drops a romantic mark that says nobody: the choice is ordinary, decides nothing, and the writer is told', async () => {
    const { sessionId } = await startLife();
    await ageTo(sessionId, 30);
    outcomeFixture();
    const told: boolean[] = [];
    turnFixture((vars, n) => {
      told.push(vars.decision.romanceUnstated === true);
      return n === 0 ? { choices: [option('lean in', { romance: 'women' }), option('leave')] } : {};
    });
    getFakeGenerator().calls.length = 0;
    const res = await turn(sessionId);
    expect(res.status).toBe(200);
    const { turn: beat } = await res.json();
    // Not refused: written once, and kept.
    expect(turnCalls()).toHaveLength(1);
    expect(beat.choices[0].label).toBe('lean in');
    const [stored] = await db
      .select()
      .from(t.turnChoices)
      .where(eq(t.turnChoices.id, beat.choices[0].id));
    expect(stored.stakes).toMatchObject({ romance: null, romanceDropped: true });
    // Picking it decides nothing about who the character is into.
    expect((await answer(sessionId, beat.id, beat.choices[0].id)).status).toBe(200);
    expect((await sessionRow(sessionId)).lifeInto).toBeNull();
    // The next situation's writer is told, once.
    const next = await beatAndAnswer(sessionId, 1);
    expect(next.beat).toBeDefined();
    await turn(sessionId);
    expect(told).toEqual([false, true, false]);
    expect(turnCalls()[1].prompt).toContain('was not counted as romantic');
    expect(turnCalls()[2].prompt).not.toContain('was not counted as romantic');
  });

  it('files a spouse as a partner, never family, and lets an outcome make someone the partner or an ex', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 30);
    turnFixture(() => ({}));
    outcomeFixture(() => ({
      newPeople: [
        // The writer filed a wife under family, and a friend as a friend.
        joiner({ name: 'Zebedee', relationship: 'your wife', kind: 'family', age: 29 }),
        joiner({ name: 'Oswin', relationship: 'gym friend', kind: 'friend', age: 31 }),
      ],
    }));
    await beatAndAnswer(sessionId, 1);
    let cast = await castOf(storylineId);
    expect(cast.find((c) => c.name === 'Zebedee')).toMatchObject({ lifeKind: 'partner' });
    outcomeFixture();
    // So a romantic choice toward her is kept.
    expect(await romance(sessionId, (vars) => leanIn(vars, 'Zebedee'))).toMatchObject({
      writes: 1,
      reason: null,
      kept: true,
    });

    // An outcome makes the friend a partner, the wife an ex, and tries the
    // same on family, which never changes.
    const family = cast.find((c) => c.lifeKind === 'family')!;
    outcomeFixture((vars) => {
      const id = (name: string) => shortId(vars.cast.find((c) => c.name === name)!.characterId);
      return {
        castChanges: [
          { characterId: id('Oswin'), kind: 'partner', relationship: 'Boyfriend' },
          { characterId: id('Zebedee'), kind: 'other', relationship: 'ex-wife' },
          { characterId: id(family.name), kind: 'partner', relationship: 'girlfriend' },
        ],
      };
    });
    await beatAndAnswer(sessionId, 1);
    cast = await castOf(storylineId);
    expect(cast.find((c) => c.name === 'Oswin')).toMatchObject({
      lifeKind: 'partner',
      relationship: 'boyfriend',
    });
    expect(cast.find((c) => c.name === 'Zebedee')).toMatchObject({
      lifeKind: 'other',
      relationship: 'ex-wife',
    });
    expect(cast.find((c) => c.name === family.name)).toMatchObject({
      lifeKind: 'family',
      relationship: family.relationship,
    });
  });

  it('holds the caps when one answer\u2019s outcome is worked out several times at once', async () => {
    const { sessionId, storylineId } = await startLife();
    const before = await castOf(storylineId);
    turnFixture(() => ({}));
    // The answer's own try fails, so the outcome is still to be worked out.
    getFakeGenerator().register(lifeConsequencePrompt, () => {
      throw new Error('writer down');
    });
    const { turn: beat } = await (await turn(sessionId)).json();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await answer(sessionId, beat.id, beat.choices[1].id)).status).toBe(200);
    await Promise.allSettled(afterWork.splice(0));
    expect(await castOf(storylineId)).toHaveLength(before.length);
    let n = 0;
    // Each writing brings two different people: six in all, were every one kept.
    outcomeFixture(() => {
      const k = 'abcdef'[n++];
      return { newPeople: [joiner({ name: `Zebedee${k}` }), joiner({ name: `Oswin${k}` })] };
    });
    const stored = (await sessionReader.getTurn(db, beat.id))!;
    const wrote = await Promise.all(
      [0, 1, 2].map(() => lifePlay.workOutLifeConsequences(accountA, stored))
    );
    warned.mockRestore();
    // All three were written (nothing stopped them asking), and one was kept.
    expect(n).toBe(3);
    expect(wrote.filter(Boolean)).toHaveLength(1);
    const joined = (await castOf(storylineId)).filter(
      (c) => !before.some((b) => b.personId === c.personId)
    );
    expect(joined).toHaveLength(MAX_JOINERS_PER_STAGE);
    // Both from one writing, never one from each.
    expect(new Set(joined.map((c) => c.name.at(-1))).size).toBe(1);
    expect(joined.every((c) => c.joinedAtAge === beat.age)).toBe(true);
    const row = (await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, beat.id)))[0];
    expect(readOutcome(row.outcome)!.joined).toHaveLength(MAX_JOINERS_PER_STAGE);
    // And a second beat in the same stage has no room, whoever asks.
    outcomeFixture(() => ({ newPeople: [joiner({ name: 'Quilla' })] }));
    await beatAndAnswer(sessionId, 1);
    expect((await castOf(storylineId)).some((c) => c.name === 'Quilla')).toBe(false);
  });

  it('never lets a child in the life be romantic: the beat is written again', async () => {
    const { sessionId, storylineId } = await startLife();
    turnFixture(() => ({}));
    outcomeFixture(() => ({
      newPeople: [
        joiner({
          name: 'Mirabel',
          relationship: 'daughter',
          description: 'Your daughter.',
          kind: 'child',
          age: 2,
        }),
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

  it('never lets someone join whose name or what they are says the twist, when every outcome written said it', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    const tells = twistPlayTells(sheet);
    // The shortest run of the twist's own words that gives it away, short
    // enough to be what someone is to the character (two twists have none
    // that short in their own words, so theirs are written here).
    const said =
      shortestLeak(tells, sheet.twist.label, 38) ??
      { 'anonymous-account': 'burner page about you', 'uncle-getting-out': 'uncle on parole' }[
        sheet.twist.id as string
      ]!;
    expect(leaksTwist(tells, [said])).toBe(true);
    const joiner = (name: string, relationship: string) => ({
      name,
      relationship,
      description: 'Someone new.',
      pronouns: 'she' as const,
      kind: 'other' as const,
      age: 30,
    });
    const before = await castOf(storylineId);
    turnFixture(() => ({}));
    let n = 0;
    // Every writing says the twist in its line, so the last is kept made safe
    // (`withoutTwist`); and it brings three people: one fine, one whose
    // relationship says it, one whose name does.
    outcomeFixture(() => {
      n++;
      return {
        line: leak(sheet),
        newPeople: [
          joiner('Zebedee', 'roommate'),
          joiner('Oswin', said),
          joiner(said.replace(/[^a-z ]/gi, ''), 'neighbor'),
        ],
      };
    });
    const { result, row } = await beatAndAnswer(sessionId, 1);
    expect(n).toBe(3);
    const joined = (await castOf(storylineId)).filter(
      (c) => !before.some((b) => b.personId === c.personId)
    );
    expect(joined.map((c) => c.name)).toEqual(['Zebedee']);
    expect((result.joined ?? []).map((j: { person: { name: string } }) => j.person.name)).toEqual([
      'Zebedee',
    ]);
    expect(readOutcome(row.outcome)!.joined).toHaveLength(1);
    // Nothing of the twist was kept anywhere a person is.
    const stored = [
      ...(await db.select().from(t.persons)).map((p) => p.name),
      ...(await db.select().from(t.personRelationships)).map((r) => r.relationshipType),
      ...(await db.select().from(t.characters)).map((c) => c.description),
    ];
    expect(leaksTwist(tells, stored)).toBe(false);
    expect(leaksTwist(tells, [JSON.stringify(result)])).toBe(false);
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
                kind: 'friend',
                age: 20,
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
                kind: 'friend',
                age: 20,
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
        {
          name: 'Oswin',
          relationship: 'coworker',
          description: leak(sheet),
          pronouns: 'he',
          kind: 'work',
          age: 30,
        },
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

describe('a writing thrown away is explained to the next one', () => {
  it('says which rule, and for romance who and why, and never keeps what was written', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    outcomeFixture();
    const dealt = await castOf(storylineId);
    const family = dealt.find((c) => c.lifeKind === 'family')!;
    const marker = 'zzqx-thrown-away-words';
    const refusedOf = async (write: (vars: LifeTurnVars) => Partial<LifeTurnOutput>) => {
      const told: Array<string | undefined> = [];
      turnFixture((vars, n) => {
        told.push(vars.decision.refused);
        return n === 0 ? write(vars) : {};
      });
      getFakeGenerator().calls.length = 0;
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { beat } = await beatAndAnswer(sessionId, 1);
      const logged = warned.mock.calls.map(([line]) => String(line)).join();
      warned.mockRestore();
      expect(told).toHaveLength(2);
      expect(told[0]).toBeUndefined();
      // Nothing that was written is quoted back into a log or the kept beat.
      expect(logged).not.toContain(marker);
      expect(JSON.stringify(beat)).not.toContain(marker);
      expect(turnCalls()[0].prompt).not.toContain('Your last writing was thrown away');
      expect(turnCalls()[1].prompt).toContain(`Your last writing was thrown away: ${told[1]}`);
      return told[1]!;
    };

    // Romance toward family: who, and why.
    const romance = await refusedOf((vars) => ({
      narrative: marker,
      choices: [
        option('lean in', {
          romance: 'women',
          involvesCharacterId: shortId(vars.cast.find((c) => c.name === family.name)!.characterId),
        }),
        option('leave'),
      ],
    }));
    expect(romance).toContain(`${family.name} is family`);
    // An adult outside the life, at 16: the ages.
    const adult = await refusedOf(() => ({
      choices: [option('lean in', { romance: 'men', romanceOutsideAge: 24 }), option('leave')],
    }));
    expect(adult).toMatch(/is 24 and the character is 16/);
    // The twist said too soon.
    const twist = await refusedOf(() => ({ narrative: `${leak(sheet)} ${marker}` }));
    expect(twist).toMatch(/twist/i);
    expect(twist).not.toContain(sheet.twist.label);
    // Moderation, by its category and the age it was checked for.
    const moderation = await refusedOf(() => ({
      narrative: `No. ${LIFE_CHECK_MARKERS.sexual} ${marker}`,
    }));
    expect(moderation).toMatch(/content check/i);
    expect(moderation).toMatch(/sexual/);
    expect(moderation).toMatch(/16/);
  });

  it('tells the outcome writer too', async () => {
    const { sessionId } = await startLife();
    turnFixture(() => ({}));
    const told: Array<string | undefined> = [];
    let n = 0;
    getFakeGenerator().register(lifeConsequencePrompt, ({ vars }) => {
      told.push(vars.refused);
      return outcome(n++ === 0 ? { line: `No. ${LIFE_CHECK_MARKERS.sexual}` } : {});
    });
    getFakeGenerator().calls.length = 0;
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await beatAndAnswer(sessionId, 1);
    warned.mockRestore();
    expect(told[0]).toBeUndefined();
    expect(told[1]).toMatch(/content check/i);
    expect(outcomeCalls()[1].prompt).toContain(`Your last writing was thrown away: ${told[1]}`);
  });

  it('lets a writer that does exactly what the overshoot line says succeed', async () => {
    const { sessionId } = await startLife();
    turnFixture(() => ({}));
    outcomeFixture();
    await beatAndAnswer(sessionId, 1);
    // 17 and a half: a year's jump reaches 18, and the cap holds it at 17.
    // The stage's last six months are shared over the situations it has left
    // (`paceUntil`, unit B3), so one jump is days, not months.
    await ageTo(sessionId, 17, 6);
    const jumps: string[] = [];
    turnFixture((vars, n) => {
      // The first writing wants a year. After that it does what it was told,
      // to the letter: the most the rewrite line allows, in the unit it
      // names, or, told nothing about the size of its jump, the year it wanted.
      const { prompt } = lifeTurnPrompt.render(vars);
      const line = prompt.split('\n').find((l) => l.includes('was thrown away')) ?? '';
      const most = line.match(/\(sinceUnit (days|months) and sinceAmount (\d+) or less/);
      const [unit, amount] =
        n === 0 || !most ? (['months', 12] as const) : ([most[1], Number(most[2])] as const);
      jumps.push(`${amount} ${unit}`);
      return {
        sinceAmount: amount,
        sinceUnit: unit as 'days' | 'months',
        narrative: `${amount} ${unit} on.`,
      };
    });
    const res = await turn(sessionId);
    expect(jumps).toHaveLength(2);
    expect(jumps[0]).toBe('12 months');
    expect(jumps[1]).toMatch(/^\d+ days$/);
    expect(res.status).toBe(200);
    expect((await res.json()).turn).toMatchObject({ age: 17, narrative: `${jumps[1]} on.` });
  });

  it('always gives a faulty fork one write that is told the fault before its slot is used', async () => {
    const { sessionId } = await startLife();
    const told: Array<string | undefined> = [];
    let writes = 0;
    turnFixture((vars) => {
      if (!vars.decision.fork) return {};
      told.push(vars.decision.forkFault);
      writes += 1;
      // Two thrown away for something else; the fork's own fault is first
      // seen on the last write of the three.
      if (writes <= 2)
        return {
          kind: 'fork',
          choices: forkChoices(),
          narrative: `No. ${LIFE_CHECK_MARKERS.sexual}`,
        };
      const choices = forkChoices();
      if (writes === 3) choices[0] = { ...choices[0], fact: null };
      return { kind: 'fork', choices };
    });
    outcomeFixture();
    const [slot] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { beat, row } = await beatAndAnswer(sessionId);
    warned.mockRestore();
    // A fourth write, told what was wrong, wrote the fork.
    expect(told).toEqual([undefined, undefined, undefined, 'options']);
    expect(beat.fork).toBe(true);
    expect(row.lifeForkSpent).toBeNull();
  });
});

describe('the extra writes come whichever order the faults do', () => {
  it('gives an overshoot its one more write after a fork fault has had its own', async () => {
    const { sessionId } = await startLife();
    const told: Array<[string | undefined, boolean]> = [];
    let writes = 0;
    turnFixture((vars) => {
      if (!vars.decision.fork) return {};
      told.push([vars.decision.forkFault, vars.decision.overshot === true]);
      writes += 1;
      const choices = forkChoices();
      // Two thrown away for something else.
      if (writes <= 2)
        return { kind: 'fork', choices, narrative: `No. ${LIFE_CHECK_MARKERS.sexual}` };
      // The third has a fork fault, and earns a fourth told why.
      if (writes === 3)
        return { kind: 'fork', choices: [{ ...choices[0], fact: null }, choices[1]] };
      // The fourth overshoots 18, and still earns one more, told the limit.
      if (writes === 4) return { kind: 'fork', choices, sinceAmount: 1, sinceUnit: 'years' };
      return { kind: 'fork', choices, sinceAmount: 2, sinceUnit: 'months' };
    });
    outcomeFixture();
    const [slot] = forkSlots(1);
    for (let i = 1; i < slot; i++) await beatAndAnswer(sessionId);
    await ageTo(sessionId, 17, 6);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await turn(sessionId);
    warned.mockRestore();
    expect(told).toEqual([
      [undefined, false],
      [undefined, false],
      [undefined, false],
      ['options', false],
      [undefined, true],
    ]);
    expect(res.status).toBe(200);
    const { turn: beat } = await res.json();
    expect(beat).toMatchObject({ fork: true, age: 17 });

    // Still bounded: five writes is the most there can be.
    await answer(sessionId, beat.id, beat.choices[1].id);
    const [, next] = forkSlots(1);
    let n = 0;
    turnFixture((vars) => {
      if (!vars.decision.fork) return {};
      n += 1;
      const choices = forkChoices();
      if (n <= 2) return { kind: 'fork', choices, narrative: `No. ${LIFE_CHECK_MARKERS.sexual}` };
      if (n === 3) return { kind: 'fork', choices: [{ ...choices[0], fact: null }, choices[1]] };
      return { kind: 'fork', choices, sinceAmount: 1, sinceUnit: 'years' };
    });
    for (let i = slot + 1; i < next; i++) {
      await ageTo(sessionId, 17, 0);
      await beatAndAnswer(sessionId);
    }
    await ageTo(sessionId, 17, 6);
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await turn(sessionId)).status).toBe(500);
    quiet.mockRestore();
    expect(n).toBe(5);
  });
});

describe('the bank and the result agree', () => {
  it('says money went down whenever a debit is written, and leaves a balance under a floor that shrank', async () => {
    const { sessionId, storylineId } = await startLife();
    await db.execute(
      sql`update storylines set life_sheet = jsonb_set(life_sheet, '{startingBalanceCents}', '0') where id = ${storylineId}`
    );
    turnFixture(() => ({}));
    outcomeFixture(() => ({ moneyStep: -4, moneyReason: 'rent', happinessStep: -1 }));
    await setMoney(accountA, 0);
    // A great roll drops the step down; play until one that isn't.
    let played = await beatAndAnswer(sessionId, 1);
    for (let i = 0; i < 8 && readOutcome(played.row.outcome)!.tier === 'great'; i++) {
      await setMoney(accountA, 0);
      played = await beatAndAnswer(sessionId, 1);
    }
    // The bar had nowhere to go, the account was debited, and the result says so.
    expect((await barsOf(accountA)).money).toBe(0);
    expect(readOutcome(played.row.outcome)!.moneyCents).toBeLessThan(0);
    expect(played.result.bars).toContainEqual({ bar: 'money', moved: 'down', reason: 'rent' });
    expect((await tabOf()).activity[0]).toMatchObject({ id: `outcome:${played.beat.id}` });

    // Stage 5's floor is deeper than stage 6's. A balance left at stage 5's
    // floor is under stage 6's: it is left as it is, nothing more is taken,
    // and with no debit the result says nothing of money.
    const deep = overdraftFloorCents(5);
    expect(deep).toBeLessThan(overdraftFloorCents(6));
    // Owed at stage 5 until its floor is reached.
    const at5 = [40, 45, 50, 55, 60, 65].find((age) => stageForAge(age).stage === 5)!;
    await ageTo(sessionId, at5);
    outcomeFixture(() => ({ moneyStep: -5, moneyReason: 'rent', happinessStep: -1 }));
    for (let i = 0; i < 12 && (await tabOf()).balance.cents > deep; i++) {
      await setMoney(accountA, 0);
      await beatAndAnswer(sessionId, 1);
    }
    expect((await tabOf()).balance.cents).toBe(deep);
    const at6 = [66, 70, 75, 80, 85].find((age) => stageForAge(age).stage === 6)!;
    await ageTo(sessionId, at6);
    expect((await tabOf()).balance.cents).toBe(deep);
    for (let i = 0; i < 3; i++) {
      await setMoney(accountA, 0);
      const owed = await beatAndAnswer(sessionId, 1);
      expect(readOutcome(owed.row.outcome)!.moneyCents).toBeNull();
      expect(owed.result.bars.some((b: { bar: string }) => b.bar === 'money')).toBe(false);
      expect((await tabOf()).balance.cents).toBe(deep);
    }
  });
});
