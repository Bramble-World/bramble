import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, asc, eq, inArray } from 'drizzle-orm';

/**
 * The fields the second design handoff needs (the life game, unit B2c),
 * through the real routes: a group chat's members and typing to the group,
 * drift said once and "quiet", a partner and an ex, each person's kind, year
 * and age, small children who don't text, the twist's reveal, a bank entry's
 * category, and a card's facts in one line.
 *
 * Against a real database and the fake generator. Clerk is stubbed (guest
 * tokens are real), and the analytics sink is a list. The harness is
 * life-forks.routes.integration.test.ts's.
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
const { stageForAge } = await import('@/lib/life/stages');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { leaksTwist } = await import('@/lib/life/guard');
const { twistPlayTells } = await import('@/lib/life/twist-play-tells');
const { env } = await import('@/env');
const sessionReader = await import('@/lib/services/sessions/sessions.reader');
const lifePlay = await import('@/lib/services/life/play.service');
const personRoute = await import('@/app/api/v1/people/[personId]/route');
const textsRoute = await import('@/app/api/v1/me/phone/texts/route');
const tabRoute = await import('@/app/api/v1/me/phone/tab/route');
const turnsService = await import('@/lib/services/generation/turns.service');
type LifeTurnVars = import('@/lib/ai/prompts/life-play.prompt').LifeTurnVars;
type LifeTurnOutput = import('@/lib/ai/prompts/life-play.prompt').LifeTurnOutput;
type LifeConsequenceVars = import('@/lib/ai/prompts/life-play.prompt').LifeConsequenceVars;
type LifeConsequenceOutput = import('@/lib/ai/prompts/life-play.prompt').LifeConsequenceOutput;

const dealRoute = await import('@/app/api/v1/life/deal/route');
const startRoute = await import('@/app/api/v1/life/deal/start/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');

const CLERK_A = 'user_life_fields_a';
const CLERK_B = 'user_life_fields_b';
const CLERKS = [CLERK_A, CLERK_B];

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
  auth.clerkIdentity.mockResolvedValue({ email: `${clerkId}@life-fields.local`, verified: true });
}

async function makeAccount(clerkId: string): Promise<string> {
  const [row] = await db
    .insert(t.users)
    .values({ clerkId, email: `${clerkId}@life-fields.local` })
    .returning({ id: t.users.id });
  return row.id;
}

const only = (name: string) => captured.filter((c) => c.event.name === name);
const sessionRow = async (sessionId: string) =>
  (await db.select().from(t.storylineSessions).where(eq(t.storylineSessions.id, sessionId)))[0];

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

const { readFacts } = await import('@/lib/life/play');
const { readGroups } = await import('@/lib/life/groups');
const { turnView } = await import('@/lib/api/views');
const groupThreadRoute = await import('@/app/api/v1/me/phone/texts/groups/[groupId]/route');
const storylineRoute = await import('@/app/api/v1/storylines/[storylineId]/route');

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

const meLifeRoute = await import('@/app/api/v1/me/life/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const { LIFE_WRITE_ATTEMPTS } = lifePlay;
const { CHILD_TEXTS_FROM_AGE } = await import('@/lib/life/child-texts');
const { QUIET_FADE } = await import('@/lib/life/cast-facts');
const { FACT_LABEL_MAX } = await import('@/lib/life/deal/types');

type Person = { id: string; name: string; isSelf: boolean };
type CastEntry = Person & Record<string, unknown>;
const meLife = async (options?: Options) =>
  (await get(meLifeRoute as never, '/api/v1/me/life', options)).json();
const castView = async (storylineId: string, options?: Options): Promise<CastEntry[]> =>
  (
    await (
      await get(storylineRoute as never, `/api/v1/storylines/${storylineId}`, options, {
        storylineId,
      })
    ).json()
  ).storyline.cast;
const personView = async (personId: string, options?: Options) =>
  get(personRoute as never, `/api/v1/people/${personId}`, options, { personId });
const answerTyped = (sessionId: string, turnId: string, text: string, options?: Options) =>
  answerRoute.POST(
    request('POST', `/api/v1/sessions/${sessionId}/answer`, { ...options, body: { turnId, text } }),
    ctx({ sessionId })
  );
const driftRows = (turnId: string) =>
  db
    .select()
    .from(t.personStandingChanges)
    .where(
      and(eq(t.personStandingChanges.turnId, turnId), eq(t.personStandingChanges.source, 'drift'))
    );
const joiner = (over: object = {}) => ({
  name: 'Zebedee',
  relationship: 'roommate',
  description: 'Your roommate, who never sleeps.',
  pronouns: 'she',
  kind: 'friend',
  age: 20,
  ...over,
});
const yearOf = (date: string) => Number(date.slice(0, 4));
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

describe('a group chat’s members, and typing to the group', () => {
  it('lists everyone in the group on the beat and in the texts app, and takes a typed reply as the message to the group', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    const person = (i: number): Person => ({
      id: cast[i].personId,
      name: cast[i].name,
      isSelf: false,
    });
    // Two people talk; a third is in the group and says nothing.
    turnFixture((vars) => ({
      surfaceKind: 'group_messages',
      clockTime: '9:41',
      notifications: [
        { senderCharacterId: handle(vars, 1), text: 'not it' },
        { senderCharacterId: handle(vars, 0), text: 'who left the door open' },
      ],
      groupName: 'The House',
      groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1), handle(vars, 2)],
      choices: [option('own up', { reply: 'it was me', risk: 'risky' }), option('say nothing')],
    }));
    outcomeFixture();
    const res = await turn(sessionId);
    expect(res.status).toBe(200);
    const { turn: beat } = await res.json();
    const [surface] = beat.surfaces;
    const everyone = [person(0), person(1), person(2)].sort(byId);
    expect(surface.type).toBe('group_messages');
    expect([...surface.members].sort(byId)).toEqual(everyone);
    // Stored as person ids on the surface, beside its senders.
    const [storedSurface] = await db
      .select()
      .from(t.turnSurfaces)
      .where(eq(t.turnSurfaces.turnId, beat.id));
    expect([...(storedSurface.payload as { memberIds: string[] }).memberIds].sort()).toEqual(
      everyone.map((p) => p.id)
    );

    // The texts app: the thread's members, beside who has sent to it.
    const texts = await textsOf();
    expect([...texts.groups[0].members].sort(byId)).toEqual(everyone);
    expect([...texts.groups[0].people].sort(byId)).toEqual([person(0), person(1)].sort(byId));
    const threadOf = async () =>
      (
        await (
          await get(
            groupThreadRoute as never,
            `/api/v1/me/phone/texts/groups/${surface.group.id}`,
            undefined,
            { groupId: surface.group.id }
          )
        ).json()
      ).thread;
    expect([...(await threadOf()).members].sort(byId)).toEqual(everyone);

    // Typable exactly as a one-to-one text beat is.
    expect(beat.typable).toEqual({ maxLength: 280 });
    // Never for a guest-less older app: a life is not there for it at all.
    const old = await answerTyped(sessionId, beat.id, 'it was me', { build: UNDER_GATE });
    expect(old.status).toBe(404);

    captured.length = 0;
    const words = 'ok it was me, i am sorry';
    const typed = await answerTyped(sessionId, beat.id, words);
    expect(typed.status).toBe(200);
    const told = await typed.json();
    // Rolled, as a typed reply to one person is: as the riskiest choice offered.
    expect(told.result).not.toBeNull();
    const choices = await db.select().from(t.turnChoices).where(eq(t.turnChoices.turnId, beat.id));
    const own = choices.find((c) => c.typed)!;
    expect(own.reply).toBe(words);
    expect(readRoll(own.roll)).toMatchObject({ risk: 'risky' });
    expect(choices.filter((c) => c.roll !== null).map((c) => c.id)).toEqual([own.id]);
    // It is the player's message to the group.
    const messages = (await threadOf()).messages;
    expect([messages.at(-1).from, messages.at(-1).sender, messages.at(-1).text]).toEqual([
      'you',
      null,
      words,
    ]);
    // Counted as a reply to a group, and never with its words.
    expect(only('reply_typed').map((c) => c.event.properties)).toEqual([
      expect.objectContaining({ outcome: 'sent', surface: 'group_messages' }),
    ]);
    expect(JSON.stringify(captured)).not.toContain('sorry');
    // The outcome writer is shown it as a quote, to the same rules.
    expect(outcomeCalls().at(-1)!.prompt).toContain(words);
  });

  it('refuses a typed reply the reply check holds, on a group as on texts, and keeps nothing', async () => {
    const { sessionId } = await startLife();
    turnFixture((vars) => ({
      surfaceKind: 'group_messages',
      clockTime: '9:41',
      notifications: [
        { senderCharacterId: handle(vars, 1), text: 'not it' },
        { senderCharacterId: handle(vars, 0), text: 'who left the door open' },
      ],
      groupName: 'The House',
      groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1)],
      choices: [option('own up', { reply: 'it was me' }), option('say nothing')],
    }));
    const { turn: beat } = await (await turn(sessionId)).json();
    expect(beat.typable).not.toBeNull();
    // The fake reply check holds its own marker, as it does on any typed reply.
    const { REPLY_CHECK_MARKERS } = await import('@/lib/onboarding/safety');
    const held = await answerTyped(
      sessionId,
      beat.id,
      `${REPLY_CHECK_MARKERS.blocked} to all of you`
    );
    expect(held.status).toBe(422);
    expect((await held.json()).error.code).toBe('REPLY_FLAGGED');
    const choices = await db.select().from(t.turnChoices).where(eq(t.turnChoices.turnId, beat.id));
    expect(choices.some((c) => c.typed)).toBe(false);
  });
});

describe('drift is said once', () => {
  it('says who time lowered on the first result after the jump, never again while they stay unseen, and marks them quiet', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    // The first situation is a group chat: two of the cast are in it, so the
    // player has met them. Nobody else has been on screen yet.
    turnFixture((vars, n) =>
      n === 0
        ? {
            surfaceKind: 'group_messages',
            clockTime: '9:41',
            notifications: [
              { senderCharacterId: handle(vars, 2), text: 'not it' },
              { senderCharacterId: handle(vars, 1), text: 'who left the door open' },
            ],
            groupName: 'The House',
            groupMemberCharacterIds: [handle(vars, 1), handle(vars, 2)],
            choices: [option('own up', { reply: 'it was me' }), option('say nothing')],
          }
        : {}
    );
    outcomeFixture();
    const first = await beatAndAnswer(sessionId, 1);
    expect(first.result.people.some((p: { drifted?: boolean }) => p.drifted)).toBe(false);
    expect(readOutcome(first.row.outcome)!.seen.sort()).toEqual(
      [cast[1].personId, cast[2].personId].sort()
    );
    const met = [cast[1].personId, cast[2].personId];
    // (Well above their floors, so that time has something to take.)
    await db
      .update(t.personStandings)
      .set({ closeness: 80 })
      .where(and(eq(t.personStandings.userId, accountA), inArray(t.personStandings.personId, met)));
    // Nobody is quiet in a life that has only just started.
    for (const member of await castView(storylineId)) expect(member).not.toHaveProperty('quiet');

    // Five of the life's years pass in one jump. The outcome of the situation
    // after it is about the first of the cast, and moves them itself.
    await ageTo(sessionId, 21, 2);
    outcomeFixture((vars) => ({
      standing: [
        { characterId: handle(vars, 0), closeness: 4, line: 'around again', memory: null },
      ],
    }));
    captured.length = 0;
    const later = await beatAndAnswer(sessionId, 1);
    const faded = (await driftRows(later.beat.id)).map((row) => row.personId);
    expect(faded.length).toBeGreaterThan(2);
    // Said of the two the player has met, and of nobody else: the rest of the
    // dealt cast faded too, and has never been on screen.
    const expected = [...met].sort();
    for (const id of met) expect(faded).toContain(id);
    const neverMet = faded.filter((id) => !met.includes(id) && id !== cast[0].personId);
    expect(neverMet.length).toBeGreaterThan(0);
    const drifted = later.result.people.filter((p: { drifted?: boolean }) => p.drifted);
    expect(drifted.map((p: { person: Person }) => p.person.id).sort()).toEqual(expected);
    for (const entry of drifted) {
      const member = cast.find((c) => c.personId === entry.person.id)!;
      expect(entry).toEqual({
        person: { id: member.personId, name: member.name, isSelf: false },
        moved: 'further',
        drifted: true,
      });
    }
    // Whoever the outcome itself is about is never said to have drifted.
    expect(
      later.result.people
        .filter((p: { person: Person }) => p.person.id === cast[0].personId)
        .every((p: { drifted?: boolean }) => p.drifted === undefined)
    ).toBe(true);
    expect(readOutcome(later.row.outcome)!.drifted.sort()).toEqual(expected);

    // Asked again it says the same; the next beat carries the same result.
    const again = await (await answer(sessionId, later.beat.id, later.beat.choices[1].id)).json();
    expect(again.result).toEqual(later.result);
    outcomeFixture();
    const { turn: next } = await (await turn(sessionId)).json();
    expect(next.result).toEqual(later.result);
    // No push, no event of its own: nothing in analytics says who drifted.
    expect(captured.map((c) => c.event.name).filter((name) => /drift|push/.test(name))).toEqual([]);

    // Quiet: everyone the fade has reached and nobody has seen since.
    const standings = new Map(
      await Promise.all(
        cast.map(async (c) => [c.personId, (await standingOf(c.personId))?.lifeFaded ?? 0] as const)
      )
    );
    // (The cast as the app reads it has the character too: never with facts.)
    const everyone = await castView(storylineId);
    expect(everyone.find((member) => member.isSelf)).toEqual({
      id: expect.any(String),
      name: expect.any(String),
      isSelf: true,
    });
    const view = everyone.filter((member) => !member.isSelf);
    expect(view.length).toBe(cast.length);
    for (const member of view) {
      const quiet = standings.get(member.id)! >= QUIET_FADE && met.includes(member.id);
      if (quiet) expect(member.quiet).toBe(true);
      else expect(member).not.toHaveProperty('quiet');
    }
    // Someone never on screen has faded as far, and is not quiet: nobody to miss.
    for (const id of neverMet) {
      expect(standings.get(id)!).toBeGreaterThanOrEqual(QUIET_FADE);
      expect(view.find((member) => member.id === id)).not.toHaveProperty('quiet');
    }
    expect(view.find((member) => member.id === cast[0].personId)).not.toHaveProperty('quiet');
    expect(view.filter((member) => member.quiet).length).toBeGreaterThan(0);

    // The situation written straight after: no time has passed, nobody is said.
    const soon = await (await answer(sessionId, next.id, next.choices[1].id)).json();
    expect(soon.result.people.some((p: { drifted?: boolean }) => p.drifted)).toBe(false);

    // Two more years: they fade further, and it is not said a second time.
    await ageTo(sessionId, 23, 4);
    const further = await beatAndAnswer(sessionId, 1);
    const fadedAgain = (await driftRows(further.beat.id)).map((row) => row.personId);
    expect(fadedAgain.filter((id) => expected.includes(id)).length).toBeGreaterThan(0);
    expect(
      further.result.people
        .filter((p: { drifted?: boolean }) => p.drifted)
        .map((p: { person: Person }) => p.person.id)
        .filter((id: string) => expected.includes(id))
    ).toEqual([]);

    // Seen again, the count starts over: a later fade is a new one, and is said.
    const who = cast.find((c) => fadedAgain.includes(c.personId) && expected.includes(c.personId))!;
    const index = cast.indexOf(who);
    outcomeFixture((vars) => ({
      standing: [{ characterId: handle(vars, index), closeness: null, line: 'back', memory: null }],
    }));
    const seen = await beatAndAnswer(sessionId, 1);
    expect((await standingOf(who.personId))!.lifeFaded).toBe(0);
    expect((await castView(storylineId)).find((m) => m.id === who.personId)).not.toHaveProperty(
      'quiet'
    );
    expect(seen.result.people.some((p: { drifted?: boolean }) => p.drifted)).toBe(false);
    outcomeFixture();
    // (Well above the floor, so that time has something to take.)
    await db
      .update(t.personStandings)
      .set({ closeness: 80 })
      .where(
        and(eq(t.personStandings.userId, accountA), eq(t.personStandings.personId, who.personId))
      );
    await ageTo(sessionId, 28);
    const afterSeen = await beatAndAnswer(sessionId, 1);
    expect((await driftRows(afterSeen.beat.id)).map((row) => row.personId)).toContain(who.personId);
    expect(
      afterSeen.result.people
        .filter((p: { drifted?: boolean }) => p.drifted)
        .map((p: { person: Person }) => p.person.id)
    ).toContain(who.personId);
  });
});

describe('who someone is in a life', () => {
  it('says each person’s kind, the year they joined and their age, and a partner or an ex once, with the years', async () => {
    const { sessionId, storylineId } = await startLife();
    const dealt = await castOf(storylineId);
    await ageTo(sessionId, 30);
    turnFixture(() => ({}));
    outcomeFixture(() => ({
      newPeople: [
        joiner({ name: 'Zebedee', relationship: 'your wife', kind: 'family', age: 29 }),
        joiner({ name: 'Oswin', relationship: 'gym friend', kind: 'friend', age: 31 }),
      ],
    }));
    const met = await beatAndAnswer(sessionId, 1);
    const joinedYear = yearOf(met.beat.date);
    let view = await castView(storylineId);
    const of = (name: string) => view.find((member) => member.name === name)!;
    expect(of('Zebedee')).toEqual({
      id: expect.any(String),
      name: 'Zebedee',
      isSelf: false,
      relationshipType: 'your wife',
      kind: 'partner',
      sinceYear: joinedYear,
      age: 29,
      together: { fromYear: joinedYear, toYear: null },
    });
    expect(of('Oswin')).toEqual({
      id: expect.any(String),
      name: 'Oswin',
      isSelf: false,
      relationshipType: 'gym friend',
      kind: 'friend',
      sinceYear: joinedYear,
      age: 31,
    });
    // The cast the life was dealt: no year, a kind from what they are, and an
    // age counted on the life's clock when one can be.
    const age = (await sessionRow(sessionId)).age!;
    for (const member of dealt) {
      const sent = of(member.name);
      expect(sent.sinceYear).toBeNull();
      expect(['child', 'family', 'partner', 'ex', 'friend', 'work', 'other']).toContain(sent.kind);
      expect(sent.relationshipType).toBe(member.relationship);
      if (member.relationship === 'mom' || member.relationship === 'dad') {
        expect(sent).toMatchObject({ kind: 'family', age: age + 28 });
      }
      if (member.relationship === 'best friend')
        expect(sent).toMatchObject({ kind: 'friend', age });
    }
    // Never a date of birth, or what the facts are worked out from.
    expect(JSON.stringify(view)).not.toMatch(/born|birth|joinedAtAge|lifeFaded|lifeKind/i);

    // Three years on, an outcome makes the friend a partner and the wife an
    // ex, and tries the same on family, which never changes.
    await ageTo(sessionId, 33);
    const family = dealt.find((c) => c.lifeKind === 'family')!;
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
    const turned = await beatAndAnswer(sessionId, 1);
    const changedYear = yearOf(turned.beat.date);
    expect(changedYear).toBeGreaterThan(joinedYear);
    expect(turned.result.changed).toEqual([
      {
        person: { id: of('Oswin').id, name: 'Oswin', isSelf: false },
        kind: 'partner',
        relationship: 'boyfriend',
      },
      {
        person: { id: of('Zebedee').id, name: 'Zebedee', isSelf: false },
        kind: 'ex',
        relationship: 'ex-wife',
      },
    ]);
    // The same on the next beat's `result`, and on no result after it.
    outcomeFixture();
    const { turn: next } = await (await turn(sessionId)).json();
    expect(next.result.changed).toEqual(turned.result.changed);
    const after = await (await answer(sessionId, next.id, next.choices[1].id)).json();
    expect(after.result).not.toHaveProperty('changed');

    view = await castView(storylineId);
    const ageNow = (await sessionRow(sessionId)).age!;
    expect(of('Zebedee')).toMatchObject({
      relationshipType: 'ex-wife',
      kind: 'ex',
      sinceYear: joinedYear,
      age: 29 + (ageNow - met.beat.age),
      together: { fromYear: joinedYear, toYear: changedYear },
    });
    expect(of('Oswin')).toMatchObject({
      relationshipType: 'boyfriend',
      kind: 'partner',
      sinceYear: joinedYear,
      together: { fromYear: changedYear, toYear: null },
    });
    expect(of(family.name)).toMatchObject({ kind: 'family', sinceYear: null });
    expect(of(family.name)).not.toHaveProperty('together');

    // One person, read alone: the same facts.
    const one = await (await personView(of('Zebedee').id as string)).json();
    expect(one.person).toMatchObject({
      name: 'Zebedee',
      relationshipType: 'ex-wife',
      kind: 'ex',
      sinceYear: joinedYear,
      together: { fromYear: joinedYear, toYear: changedYear },
    });
    // An app under the gate is told none of it: a life's people are not there.
    expect((await personView(of('Zebedee').id as string, { build: UNDER_GATE })).status).toBe(404);
    const gone = await get(
      storylineRoute as never,
      `/api/v1/storylines/${storylineId}`,
      { build: UNDER_GATE },
      { storylineId }
    );
    expect(gone.status).toBe(404);
    // Nothing of who changed in analytics.
    expect(JSON.stringify(captured)).not.toMatch(/zebedee|oswin|boyfriend|ex-wife/i);
  });

  it('never makes or says a change whose words give the twist away', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    await ageTo(sessionId, 22);
    turnFixture(() => ({}));
    outcomeFixture(() => ({ newPeople: [joiner({ name: 'Oswin', relationship: 'gym friend' })] }));
    await beatAndAnswer(sessionId, 1);
    // Every outcome written puts the twist in what Oswin now is.
    const said = shortestLeak(twistPlayTells(sheet), sheet.twist.label, 40) ?? leak(sheet);
    outcomeFixture((vars) => ({
      castChanges: [
        {
          characterId: shortId(vars.cast.find((c) => c.name === 'Oswin')!.characterId),
          kind: 'partner',
          relationship: said,
        },
      ],
    }));
    getFakeGenerator().calls.length = 0;
    const { result, row } = await beatAndAnswer(sessionId, 1);
    // Still sealed, so the guard was on for every write.
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
    expect(outcomeCalls()).toHaveLength(LIFE_WRITE_ATTEMPTS);
    expect(result).not.toHaveProperty('changed');
    expect(readOutcome(row.outcome)!.changed).toEqual([]);
    expect(JSON.stringify([result, await castView(storylineId)])).not.toContain(said);
    expect((await castOf(storylineId)).find((c) => c.name === 'Oswin')).toMatchObject({
      lifeKind: 'friend',
      relationship: 'gym friend',
    });
  });
});

describe('small children don’t text', () => {
  const texts = (who: string, words = 'mama') => ({
    surfaceKind: 'imessage_notifications' as const,
    clockTime: '9:41',
    notifications: [{ senderCharacterId: who, text: words }],
    choices: [option('answer', { reply: 'hi' }), option('let it ring')],
  });

  it('has a child under twelve send nothing: written again told why, then kept without what they sent, and from twelve they text', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 30);
    // Nobody in the dealt cast is old enough to die: the group chat below
    // names the first two, and a parent past 50 could die along the way.
    await db
      .update(t.characters)
      .set({ bornAtAge: 0 })
      .where(eq(t.characters.storylineId, storylineId));
    turnFixture(() => ({}));
    outcomeFixture(() => ({
      newPeople: [
        joiner({
          name: 'Junebug',
          relationship: 'daughter',
          description: 'Your newborn daughter.',
          kind: 'child',
          age: 0,
        }),
      ],
    }));
    const born = await beatAndAnswer(sessionId, 1);
    outcomeFixture();
    const cast = await castOf(storylineId);
    const kid = cast.find((c) => c.name === 'Junebug')!;
    expect(kid).toMatchObject({ lifeKind: 'child' });
    expect((await castView(storylineId)).find((m) => m.name === 'Junebug')).toEqual({
      id: kid.personId,
      name: 'Junebug',
      isSelf: false,
      relationshipType: 'daughter',
      kind: 'child',
      sinceYear: yearOf(born.beat.date),
      // Always sent for a child, a newborn included.
      age: 0,
      texts: false,
    });
    const kidHandle = shortId(kid.characterId);

    // The writer has her text. Told why, it stops: one more write, no more.
    turnFixture((vars) =>
      vars.decision.refused ? texts(handle(vars, 0), 'call me') : texts(kidHandle)
    );
    getFakeGenerator().calls.length = 0;
    let res = await turn(sessionId);
    expect(res.status).toBe(200);
    let beat = (await res.json()).turn;
    expect(turnCalls()).toHaveLength(2);
    // The writers are told the rule, and the rewrite is told who and why.
    expect(turnCalls()[0].system).toContain(`under ${CHILD_TEXTS_FROM_AGE} has no phone`);
    expect(turnCalls()[0].prompt).not.toContain('Your last writing was thrown away');
    expect(turnCalls()[1].prompt).toMatch(
      new RegExp(
        `Your last writing was thrown away: it had Junebug send .*under ${CHILD_TEXTS_FROM_AGE}`
      )
    );
    expect(beat.surfaces[0].notifications[0].sender.name).toBe(cast[0].name);
    await answer(sessionId, beat.id, beat.choices[1].id);

    // Still texting on the last write: the beat earns one more, told to
    // leave her out of the situation altogether, and that one is kept whole.
    turnFixture((vars, n) =>
      n < LIFE_WRITE_ATTEMPTS
        ? texts(kidHandle)
        : { narrative: 'The house is quiet for once.', choices: [option('nap'), option('clean')] }
    );
    getFakeGenerator().calls.length = 0;
    res = await turn(sessionId);
    expect(res.status).toBe(200);
    beat = (await res.json()).turn;
    expect(turnCalls()).toHaveLength(LIFE_WRITE_ATTEMPTS + 1);
    expect(turnCalls().at(-1)!.prompt).toMatch(/write a situation Junebug is not part of at all/);
    expect(turnCalls().at(-2)!.prompt).not.toMatch(/not part of at all/);
    expect(beat.narrative).toBe('The house is quiet for once.');
    expect(beat.choices.map((c: { label: string }) => c.label)).toEqual(['nap', 'clean']);
    await answer(sessionId, beat.id, beat.choices[1].id);

    // A writer that never stops, even then: one more write and no more, and
    // the beat is kept with what she sent taken out. Nothing is left of it:
    // a plain beat, with no reply to send and nothing to act on.
    turnFixture(() => texts(kidHandle));
    getFakeGenerator().calls.length = 0;
    res = await turn(sessionId);
    expect(res.status).toBe(200);
    beat = (await res.json()).turn;
    expect(turnCalls()).toHaveLength(LIFE_WRITE_ATTEMPTS + 1);
    expect(beat.surfaces).toEqual([]);
    expect(beat.choices.every((c: { reply: string | null }) => c.reply === null)).toBe(true);
    expect(beat.choices.every((c: { act: unknown }) => c.act === null)).toBe(true);
    expect(beat.typable).toBeNull();
    expect(JSON.stringify(beat)).not.toContain('mama');
    expect(
      await db.select().from(t.turnSurfaces).where(eq(t.turnSurfaces.turnId, beat.id))
    ).toEqual([]);
    const kept = await db.select().from(t.turnChoices).where(eq(t.turnChoices.turnId, beat.id));
    expect(kept.every((c) => c.reply === null && c.act === null)).toBe(true);
    await answer(sessionId, beat.id, beat.choices[1].id);

    // The same when what she sent was a request for money: no surface, and
    // no choice left that pays or declines it.
    turnFixture(() => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: 'request',
      bankCharacterId: kidHandle,
      bankAmount: 5,
      bankNote: 'candy',
      choices: [option('pay', { act: 'bank_pay' }), option('no', { act: 'bank_decline' })],
    }));
    res = await turn(sessionId);
    expect(res.status).toBe(200);
    beat = (await res.json()).turn;
    expect(beat.surfaces).toEqual([]);
    expect(beat.choices.every((c: { act: unknown }) => c.act === null)).toBe(true);
    expect(JSON.stringify(beat)).not.toContain('candy');

    // Only listed in a group, and saying nothing: taken off the list on the
    // last write, with no further write. The situation never said she texted.
    await answer(sessionId, beat.id, beat.choices[1].id);
    turnFixture((vars) => ({
      surfaceKind: 'group_messages',
      clockTime: '9:41',
      notifications: [
        { senderCharacterId: handle(vars, 1), text: 'dinner at 6' },
        { senderCharacterId: handle(vars, 0), text: 'who is cooking' },
      ],
      groupName: 'Sunday Dinner',
      groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1), kidHandle],
      choices: [option('me', { reply: 'i will' }), option('say nothing')],
    }));
    getFakeGenerator().calls.length = 0;
    res = await turn(sessionId);
    beat = (await res.json()).turn;
    expect(turnCalls()).toHaveLength(LIFE_WRITE_ATTEMPTS);
    expect(beat.surfaces[0].type).toBe('group_messages');
    expect(beat.surfaces[0].members.map((p: Person) => p.name)).not.toContain('Junebug');
    expect(beat.choices[0].reply).toBe('i will');
    await answer(sessionId, beat.id, beat.choices[1].id);

    // Never added to a group chat, and never a sender in one: the others stay.
    turnFixture((vars) => ({
      surfaceKind: 'group_messages',
      clockTime: '9:41',
      notifications: [
        { senderCharacterId: kidHandle, text: 'mama' },
        { senderCharacterId: handle(vars, 1), text: 'not it' },
        { senderCharacterId: handle(vars, 0), text: 'who left the door open' },
      ],
      groupName: 'The House',
      groupMemberCharacterIds: [handle(vars, 0), handle(vars, 1), kidHandle],
      choices: [option('own up', { reply: 'it was me' }), option('say nothing')],
    }));
    beat = (await (await turn(sessionId)).json()).turn;
    expect(beat.surfaces[0].type).toBe('group_messages');
    const names = (list: Person[]) => list.map((p) => p.name).sort();
    expect(names(beat.surfaces[0].members)).toEqual([cast[0].name, cast[1].name].sort());
    expect(names(beat.surfaces[0].messages.map((m: { sender: Person }) => m.sender))).not.toContain(
      'Junebug'
    );
    expect(readGroups((await sessionRow(sessionId)).lifeGroups)[0].members).not.toContain(
      kid.characterId
    );
    await answer(sessionId, beat.id, beat.choices[1].id);

    // The year she is twelve, she texts like anyone: one write, kept as written.
    const bornAt = (await castOf(storylineId)).find((c) => c.name === 'Junebug')!.bornAtAge!;
    await ageTo(sessionId, bornAt + CHILD_TEXTS_FROM_AGE);
    turnFixture(() => texts(kidHandle, 'can i go to mias'));
    getFakeGenerator().calls.length = 0;
    res = await turn(sessionId);
    expect(res.status).toBe(200);
    beat = (await res.json()).turn;
    expect(turnCalls()).toHaveLength(1);
    expect(beat.surfaces[0].notifications[0]).toEqual({
      sender: { id: kid.personId, name: 'Junebug', isSelf: false },
      text: 'can i go to mias',
    });
    const grown = (await castView(storylineId)).find((m) => m.name === 'Junebug')!;
    expect(grown.age).toBe(beat.age - bornAt);
    expect(grown.age).toBeGreaterThanOrEqual(CHILD_TEXTS_FROM_AGE);
    expect(grown).not.toHaveProperty('texts');
  });
});

describe('the twist’s reveal', () => {
  it('marks the beat the server stamped, and says on the life when it came out and what that beat came to', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    turnFixture(() => ({}));
    outcomeFixture();
    const early = await beatAndAnswer(sessionId, 1);
    expect(early.beat).not.toHaveProperty('revealsTwist');
    expect((await meLife()).character.twist).toEqual({ tease: sheet.twist.tease, revealed: false });

    // Past the second stage with the twist still sealed: the server forces
    // it on the next situation, whatever the writer does.
    await ageTo(sessionId, 27);
    const res = await turn(sessionId);
    expect(res.status).toBe(200);
    const { turn: reveal } = await res.json();
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeInstanceOf(Date);
    expect(reveal.revealsTwist).toBe(true);
    // Out, its beat not answered yet: when, and no line so far.
    expect((await meLife()).character.twist).toEqual({
      tease: sheet.twist.tease,
      revealed: true,
      revealedAtAge: reveal.age,
      line: null,
    });

    outcomeFixture(() => ({ line: 'You read the letter twice.' }));
    const told = await (await answer(sessionId, reveal.id, reveal.choices[1].id)).json();
    expect(told.result.line).toBe('you read the letter twice.');
    const out = {
      tease: sheet.twist.tease,
      revealed: true,
      revealedAtAge: reveal.age,
      line: 'you read the letter twice.',
    };
    expect((await meLife()).character.twist).toEqual(out);

    // Only that beat is marked: not the next one, and not when read back.
    outcomeFixture(() => ({ line: 'Something else entirely.' }));
    await ageTo(sessionId, 31);
    const next = await beatAndAnswer(sessionId, 1);
    expect(next.beat).not.toHaveProperty('revealsTwist');
    expect((await meLife()).character.twist).toEqual(out);
    const open = await (await turn(sessionId)).json();
    expect(open.turn).not.toHaveProperty('revealsTwist');
    const read = await (
      await sessionRoute.GET(request('GET', `/api/v1/sessions/${sessionId}`), ctx({ sessionId }))
    ).json();
    expect(read.session.turn.id).toBe(open.turn.id);
    expect(read.session.turn).not.toHaveProperty('revealsTwist');
    // In the history it is the one beat marked.
    expect(
      read.session.history
        .filter((past: { turn: { revealsTwist?: boolean } }) => past.turn.revealsTwist)
        .map((past: { turn: { id: string } }) => past.turn.id)
    ).toEqual([reveal.id]);
    const stored = (await sessionReader.getTurn(db, reveal.id))!;
    expect(stored.revealsTwist).toBe(true);
    expect(turnView(stored, undefined, { phoneApps: true, lives: true }).revealsTwist).toBe(true);
    // Never to an app that does not play lives, and never the twist's own words.
    expect(turnView(stored, undefined, { phoneApps: true })).not.toHaveProperty('revealsTwist');
    expect(await meLife({ build: UNDER_GATE })).not.toHaveProperty('character');
    const sent = JSON.stringify(await meLife());
    expect(sent).not.toContain(sheet.twist.text);
    expect(sent).not.toContain(sheet.twist.label);
  });

  it('marks the beat the writer chose, when it may', async () => {
    const { sessionId, storylineId } = await startLife();
    const sheet = await sheetOf(storylineId);
    turnFixture(() => ({}));
    outcomeFixture();
    for (let i = 0; i < 6; i++) await beatAndAnswer(sessionId, 1);
    turnFixture(() => ({ revealsTwist: true, kind: 'scandal', narrative: leak(sheet) }));
    const { turn: reveal } = await (await turn(sessionId)).json();
    expect(reveal.revealsTwist).toBe(true);
    expect((await meLife()).character.twist).toMatchObject({
      revealed: true,
      revealedAtAge: reveal.age,
      line: null,
    });
    // A mark on a later beat is no second reveal.
    await answer(sessionId, reveal.id, reveal.choices[1].id);
    const { turn: after } = await (await turn(sessionId)).json();
    expect(after).not.toHaveProperty('revealsTwist');
    expect((await meLife()).character.twist.revealedAtAge).toBe(reveal.age);
  });
});

describe('a bank entry’s category', () => {
  it('is the outcome writer’s pick on an entry an outcome wrote, follows the surface on a bank beat, and is only in a life', async () => {
    const { sessionId } = await startLife();
    turnFixture(() => ({}));
    await setMoney(accountA, 50);
    const entryOf = async (turnId: string) =>
      (await tabOf()).activity.find((entry: { turnId: string }) => entry.turnId === turnId);

    // The writer says what kind of money it was, beside its one word. (The
    // roll decides whether money moves at all, so this is played until it does.)
    outcomeFixture(() => ({
      moneyStep: -3,
      moneyReason: 'rent',
      moneyCategory: 'home',
      happinessStep: -1,
    }));
    let paid: Awaited<ReturnType<typeof beatAndAnswer>> | null = null;
    for (let tries = 0; tries < 12 && !paid; tries++) {
      await setMoney(accountA, 50);
      const played = await beatAndAnswer(sessionId, 1);
      if (readOutcome(played.row.outcome)!.moneyCents) paid = played;
      // No entry written: no kind of money kept.
      else expect(readOutcome(played.row.outcome)!.moneyCategory).toBeNull();
    }
    expect(paid).not.toBeNull();
    expect(outcomeCalls().at(-1)!.system).toContain('moneyCategory');
    expect(readOutcome(paid!.row.outcome)!.moneyCategory).toBe('home');
    expect(await entryOf(paid!.beat.id)).toMatchObject({
      id: `outcome:${paid!.beat.id}`,
      note: 'rent',
      category: 'home',
    });
    // It gave none: other.
    outcomeFixture(() => ({ moneyStep: 3, moneyReason: 'wages', happinessStep: null }));
    let earned: Awaited<ReturnType<typeof beatAndAnswer>> | null = null;
    for (let tries = 0; tries < 12 && !earned; tries++) {
      await setMoney(accountA, 50);
      const played = await beatAndAnswer(sessionId, 1);
      if (readOutcome(played.row.outcome)!.moneyCents) earned = played;
    }
    expect(earned).not.toBeNull();
    expect(readOutcome(earned!.row.outcome)!.moneyCategory).toBe('other');
    expect(await entryOf(earned!.beat.id)).toMatchObject({ note: 'wages', category: 'other' });
    // The result never says it: the bank does.
    expect(JSON.stringify([paid!.result, earned!.result])).not.toMatch(/category|"home"/);

    // A bank beat follows the surface: someone in the life, then a merchant.
    await setMoney(accountA, 50);
    outcomeFixture(() => ({ moneyCategory: 'health' }));
    turnFixture((vars) => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: 'received',
      bankCharacterId: handle(vars),
      bankAmount: 40,
      bankNote: 'for the tickets',
    }));
    const fromPerson = await beatAndAnswer(sessionId, 1);
    expect(await entryOf(fromPerson.beat.id)).toMatchObject({
      kind: 'received',
      category: 'person',
    });
    turnFixture(() => ({
      surfaceKind: 'bank_transaction',
      clockTime: '9:41',
      bankKind: 'purchase',
      bankCharacterId: null,
      bankMerchant: 'corner deli',
      bankAmount: 6,
      bankNote: 'a sandwich',
    }));
    const bought = await beatAndAnswer(sessionId, 1);
    expect(await entryOf(bought.beat.id)).toMatchObject({ kind: 'purchase', category: 'shopping' });

    // Every entry of a life's account has one, from the six.
    const tab = await tabOf();
    expect(tab.activity.length).toBeGreaterThanOrEqual(2);
    for (const entry of tab.activity) {
      expect(['home', 'work', 'person', 'shopping', 'health', 'other']).toContain(entry.category);
    }
    // An app that does not play lives is shown the story game's account: no categories.
    const old = await tabOf({ build: UNDER_GATE });
    expect(JSON.stringify(old)).not.toMatch(/category|lifeDate/);
    // And never in analytics.
    expect(JSON.stringify(captured)).not.toMatch(/"home"|category/);
  });
});

describe('a card’s facts', () => {
  it('are one line each on every life dealt, and the writer is still told the set-up in full', async () => {
    getFakeGenerator().calls.length = 0;
    const dealt = await dealRoute.POST(request('POST', '/api/v1/life/deal'), ctx({}));
    const { deal } = await dealt.json();
    for (const part of ['family', 'money', 'gift', 'ambition'] as const) {
      expect(deal.sheet[part].label.length).toBeLessThanOrEqual(FACT_LABEL_MAX);
      expect(deal.sheet[part].label.length).toBeGreaterThan(0);
    }
    const [call] = getFakeGenerator().calls.filter((c) => c.promptName === 'life.deal');
    const { draw } = call.vars as { draw: import('@/lib/life/deal/types').LifeDraw };
    expect(call.prompt).toContain(`Family: ${draw.family.detail ?? draw.family.label}`);
    expect(call.prompt).toContain(`Money: ${draw.money.detail ?? draw.money.label}`);
    // The card's words are the ingredient's own, as dealt.
    expect(deal.sheet.family.label).toBe(draw.family.label);
  });
});

describe('the notebook’s life page', () => {
  it('is told the dealt facts and premise as the deal showed them, and so far: fork picks and outcomes’ facts, newest six, never the sealed twist', async () => {
    const dealt = await dealRoute.POST(request('POST', '/api/v1/life/deal'), ctx({}));
    const { deal } = await dealt.json();
    const started = await startRoute.POST(
      request('POST', '/api/v1/life/deal/start', {
        body: { dealId: deal.id, rerollsLeft: deal.rerollsLeft },
      }),
      ctx({})
    );
    const { life } = await started.json();
    const sessionId: string = life.sessionId;
    const sheet = await sheetOf(life.storylineId);

    // Before anything is played: the card's own words, and nothing so far.
    let character = (await meLife()).character;
    expect(character.premise).toBe(deal.sheet.premise);
    expect(character.family).toEqual(deal.sheet.family);
    expect(character.money).toEqual(deal.sheet.money);
    expect(character.gift).toEqual(deal.sheet.gift);
    expect(character.ambition).toEqual(deal.sheet.ambition);
    expect(character.soFar).toEqual([]);

    // A big fork's pick, and what two outcomes made true.
    turnFixture((vars) => (vars.decision.fork ? { kind: 'fork', choices: forkChoices() } : {}));
    let n = 0;
    outcomeFixture(() => {
      n += 1;
      return n === 1 ? { facts: ['You moved in with your aunt.'] } : {};
    });
    await beatAndAnswer(sessionId, 1);
    let forked: Awaited<ReturnType<typeof beatAndAnswer>> | null = null;
    for (let tries = 0; tries < 8 && !forked; tries++) {
      const played = await beatAndAnswer(sessionId, 0);
      if (played.beat.fork === true) forked = played;
    }
    expect(forked).not.toBeNull();
    outcomeFixture(() => ({ facts: ['you work nights at the cannery.'] }));
    turnFixture(() => ({}));
    await beatAndAnswer(sessionId, 1);
    character = (await meLife()).character;
    expect(character.soFar).toEqual([
      'moved in with your aunt',
      'went to ohio state',
      'work nights at the cannery',
    ]);
    // Exactly what the life keeps, as lines: nothing made up on read.
    const kept = readFacts((await sessionRow(sessionId)).lifeFacts);
    expect(kept.map((fact) => fact.text)).toEqual([
      'you moved in with your aunt.',
      'you went to ohio state.',
      'you work nights at the cannery.',
    ]);

    // A fact that says the twist, while it is sealed, is left out; the rest stay.
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
    const said = leak(sheet);
    const more = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ text: `you kept note ${x}.`, age: 17 }));
    await db
      .update(t.storylineSessions)
      .set({ lifeFacts: [...kept, { text: said, age: 17 }, ...more] })
      .where(eq(t.storylineSessions.id, sessionId));
    character = (await meLife()).character;
    expect(character.soFar).toEqual([
      'work nights at the cannery',
      ...['a', 'b', 'c', 'd', 'e'].map((x) => `kept note ${x}`),
    ]);
    expect(JSON.stringify(character)).not.toContain(said.toLowerCase().slice(0, 24));
    // Once the twist is out it is a fact of the life like any other.
    await db
      .update(t.storylineSessions)
      .set({ twistRevealedAt: new Date() })
      .where(eq(t.storylineSessions.id, sessionId));
    character = (await meLife()).character;
    expect(character.soFar).toHaveLength(6);
    expect(character.soFar[0]).not.toBe('work nights at the cannery');
    // Never the sheet's own twist fields, whatever is revealed.
    expect(Object.keys(character.twist).sort()).toEqual(
      ['line', 'revealed', 'revealedAtAge', 'tease'].sort()
    );

    // An app that does not play lives is told none of it.
    const old = await meLife({ build: UNDER_GATE });
    expect(Object.keys(old)).toEqual(['life']);
    expect(JSON.stringify(old)).not.toMatch(/soFar|premise|cannery/);
    // Nothing of it in analytics.
    expect(JSON.stringify(captured)).not.toMatch(/cannery|aunt|ohio/i);
  });
});

describe('a kind that could give the sealed twist away', () => {
  it('is not sent as family while the twist is sealed, when the words shown do not say family', async () => {
    const { sessionId, storylineId } = await startLife();
    await ageTo(sessionId, 17);
    turnFixture(() => ({}));
    // The outcome writer knows the twist: it files who joins as family,
    // under words that say nothing of the kind.
    outcomeFixture(() => ({
      newPeople: [
        // Never a name the deal can give: the dealt cast is random.
        joiner({ name: 'Wrenna', relationship: 'new girl at school', kind: 'family', age: 17 }),
        joiner({ name: 'Oswin', relationship: 'your cousin', kind: 'family', age: 17 }),
      ],
    }));
    await beatAndAnswer(sessionId, 1);
    expect((await sessionRow(sessionId)).twistRevealedAt).toBeNull();
    const stored = await castOf(storylineId);
    expect(stored.find((c) => c.name === 'Wrenna')).toMatchObject({ lifeKind: 'family' });
    let view = await castView(storylineId);
    const of = (name: string) => view.find((member) => member.name === name)!;
    expect(of('Wrenna')).toMatchObject({ relationshipType: 'new girl at school', kind: 'other' });
    // Someone whose shown words are the tie is family, sealed or not.
    expect(of('Oswin')).toMatchObject({ relationshipType: 'your cousin', kind: 'family' });
    const one = await (await personView(of('Wrenna').id)).json();
    expect(one.person.kind).toBe('other');
    // Once the twist is out, the kind the life keeps.
    await db
      .update(t.storylineSessions)
      .set({ twistRevealedAt: new Date() })
      .where(eq(t.storylineSessions.id, sessionId));
    view = await castView(storylineId);
    expect(of('Wrenna').kind).toBe('family');
  });
});

describe('a life that has ended', () => {
  it('keeps its people’s facts on every read, not on some', async () => {
    const { sessionId, storylineId } = await startLife();
    const cast = await castOf(storylineId);
    const { lifeCastFacts, personLifeFacts, currentLifeFacts } =
      await import('@/lib/services/life/cast-facts.service');
    const read = async () => ({
      cast: await lifeCastFacts(accountA, storylineId, { lives: true }),
      one: await personLifeFacts(accountA, cast[0].personId, { lives: true }),
      current: await currentLifeFacts(accountA, { lives: true }),
    });
    const going = await read();
    expect(going.cast!.get(cast[0].personId)).toEqual(going.one);
    expect(going.current!.get(cast[0].personId)).toEqual(going.one);
    await db
      .update(t.storylineSessions)
      .set({ endedAt: new Date() })
      .where(eq(t.storylineSessions.id, sessionId));
    const ended = await read();
    expect(ended.one).toEqual(going.one);
    expect(ended.cast!.get(cast[0].personId)).toEqual(going.one);
    expect(ended.current).not.toBeNull();
    expect(ended.current!.get(cast[0].personId)).toEqual(going.one);
    // And still nothing for an app that does not play lives.
    expect(await currentLifeFacts(accountA, { lives: false })).toBeNull();
  });
});
