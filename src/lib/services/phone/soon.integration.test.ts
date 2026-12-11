import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';

/**
 * soon, the phone's calendar (phone apps, phase 3), through the real handlers
 * against a real database and the fake model: the time zone header, calendar
 * invites written and answered through `/answer`, plans from the consequence
 * step, the month endpoint, and who may see what.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      PHONE_APPS: 'admins',
      // Life state on for admins: plans ride on the life consequence step.
      LIFE_STATE: 'admins',
      LIFE_SCREEN: 'off',
      STANDING_ON_SCREEN: 'off',
      SETTLE_ALONGSIDE: 'off',
      PAUSES_ROLLOUT: 'off',
      MORE_SURFACES: 'off',
    },
  };
});
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));

const { env: realEnv } = await import('@/env');
const env = realEnv as { PHONE_APPS: 'admins' | 'on' | 'off' };
const { db } = await import('@/index');
const {
  duets,
  planPeople,
  plans,
  storyTemplates,
  storylines: storylinesTable,
  storylineSessions,
  storyTurns,
  users,
} = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const timeline = await import('@/lib/services/timeline/timeline.service');
const { generateConsequences, generateTurn } =
  await import('@/lib/services/generation/turns.service');
const { getGenerator } = await import('@/lib/ai');
const { NOTHING_ABOUT_THE_READER } = await import('@/lib/ai/fixtures');
const { turnPhoneAppsPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { lifePlansConsequencePrompt } = await import('@/lib/ai/prompts/consequence.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { purgeUsersByEmail } = await import('@/lib/services/users/users.writer');
const { deleteStory } = await import('@/lib/services/chatgpt/chatgpt.service');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { addDays, localDate, resolveWhen } = await import('@/lib/phone/soon/dates');

const meRoute = await import('@/app/api/me/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const soonRoute = await import('@/app/api/v1/me/phone/soon/route');

const ADMIN = 'user_soon_admin';
const PLAYER = 'user_soon_player';
const PARTNER = 'user_soon_partner';
const EVERYONE = [ADMIN, PLAYER, PARTNER];
const GUESTS: string[] = [];

const NEW_APP = 'ios/1.2 (49)';
const OLD_APP = 'ios/1.1 (48)';
const NY = 'America/New_York';

const request = (
  path: string,
  init: { method?: string; app?: string; body?: unknown; zone?: string } = {}
) => {
  const headers: Record<string, string> = {};
  if (init.app) headers['x-bramble-client'] = init.app;
  if (init.zone !== undefined) headers['x-bramble-timezone'] = init.zone;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://api.test${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
};
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

let current = '';
auth.requireCurrentUser.mockImplementation(async () => {
  const user = await userReader.getUserById(current);
  if (!user) throw new Error(`test fixture: no user ${current}`);
  return user;
});
const as = (userId: string) => (current = userId);

type Story = {
  userId: string;
  storylineId: string;
  sessionId: string;
  maya: { personId: string; characterId: string };
  nessa: { personId: string; characterId: string };
  michael: { personId: string; characterId: string };
};

/** Maya and Nessa met from the first beat; Michael only much later. */
async function seedStory(userId: string, title = 'The spare key'): Promise<Story> {
  const storyline = await storylines.createStoryline(userId, {
    title,
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const nessa = await persons.createPerson(userId, { name: 'Nessa' });
  const michael = await persons.createPerson(userId, { name: 'Michael' });
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  const c = await storylines.castCharacter(userId, storyline.id, nessa.id);
  const d = await storylines.castCharacter(userId, storyline.id, michael.id);
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id, c.id],
  });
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
  const session = await sessions.startSession(userId, storyline.id);
  return {
    userId,
    storylineId: storyline.id,
    sessionId: session.id,
    maya: { personId: maya.id, characterId: b.id },
    nessa: { personId: nessa.id, characterId: c.id },
    michael: { personId: michael.id, characterId: d.id },
  };
}

async function makeUser(clerkId: string, role: 'admin' | 'player', timeZone: string | null = NY) {
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@soon.local`, role, timeZone })
    .returning({ id: users.id });
  return user.id;
}

const NO_INVITE = {
  // tab's fields, which the phone-apps writer has too: no money here.
  bankKind: null,
  bankCharacterId: null,
  bankMerchant: null,
  bankAmount: null,
  bankNote: null,
  bankWhat: null,
  bankWhen: null,
  inviteFromCharacterId: null,
  inviteTitle: null,
  inviteDay: null,
  inviteWeekday: null,
  inviteInDays: null,
  inviteMonth: null,
  inviteDayOfMonth: null,
  inviteTime: null,
  invitePlace: null,
  inviteNote: null,
  inviteGoingCharacterIds: [] as string[],
};

/** What the phone-apps writer writes next: Maya's invite to saturday, or a plain beat. */
let writesInvite = true;
const fake = getGenerator() as import('@/lib/ai').FakeGenerator;
fake.register(turnPhoneAppsPrompt, ({ vars }) => {
  const id = (name: string) => vars.storyline.characters.find((c) => c.name === name)?.id;
  const maya = id('Maya')!;
  if (!writesInvite) {
    return {
      isEnding: false,
      headline: 'Nothing happens.',
      surfaceKind: 'none' as const,
      clockTime: null,
      dateLabel: null,
      notifications: [],
      ...NO_INVITE,
      narrative: 'You wait.',
      replyLater: 'none' as const,
      blockedByCharacterId: null,
      choices: [
        { label: 'Wait', description: null, reply: null, act: 'none' },
        // An act on a beat with no invite is no act.
        { label: 'Leave', description: null, reply: null, act: 'calendar_accept' },
      ],
    };
  }
  return {
    isEnding: false,
    headline: 'Maya just invited you to something.',
    surfaceKind: 'calendar_invite' as const,
    clockTime: '1:47',
    dateLabel: null,
    notifications: [],
    ...NO_INVITE,
    inviteFromCharacterId: shortId(maya),
    inviteTitle: "party at maya's",
    inviteDay: 'weekday' as const,
    inviteWeekday: 'saturday' as const,
    inviteInDays: null,
    inviteMonth: null,
    inviteDayOfMonth: null,
    inviteTime: '21:00',
    invitePlace: "maya's place",
    inviteNote: 'bring snacks or bring vibes',
    // Nessa is met; Michael is not (he's only in the cast the model wasn't shown).
    inviteGoingCharacterIds: [id('Nessa'), id('Michael')].flatMap((c) => (c ? [shortId(c)] : [])),
    narrative: 'You look at the date.',
    replyLater: 'none' as const,
    blockedByCharacterId: null,
    choices: [
      { label: "I'm in", description: null, reply: null, act: 'calendar_accept' },
      { label: "Can't make it", description: null, reply: null, act: 'calendar_decline' },
      { label: "Ask who's going", description: null, reply: "who's going?", act: 'none' },
    ],
  };
});

/** The coming saturday in New York: what "saturday" means right now. */
const comingSaturday = () =>
  resolveWhen(
    {
      day: 'weekday',
      weekday: 'saturday',
      inDays: null,
      month: null,
      dayOfMonth: null,
      time: null,
    },
    new Date(),
    NY
  )!.date;

type TurnBody = {
  turn: {
    id: string;
    surfaces: Array<Record<string, unknown> & { type: string }>;
    choices: Array<{ id: string; label: string; act: unknown }>;
  };
};

async function writeBeat(story: Story, app?: string) {
  as(story.userId);
  const response = await turnRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/turn`, { method: 'POST', app }),
    ctx({ sessionId: story.sessionId })
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as TurnBody).turn;
}

async function answer(story: Story, turn: TurnBody['turn'], choice: number, app?: string) {
  as(story.userId);
  const response = await answerRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/answer`, {
      method: 'POST',
      app,
      body: { turnId: turn.id, choiceId: turn.choices[choice].id },
    }),
    ctx({ sessionId: story.sessionId })
  );
  expect(response.status).toBe(200);
  await drain();
  return ((await response.json()) as TurnBody).turn;
}

type PlanBody = {
  id: string;
  title: string;
  date: string;
  time: string | null;
  timeLabel: string | null;
  status: string;
  source: string;
  from: { id: string; name: string } | null;
  people: Array<{ id: string; name: string }>;
  approximate: boolean;
  story: { storylineId: string; sessionId: string; title: string; ended: boolean };
  faded: boolean;
};
type SoonBody = {
  month: string;
  today: string;
  timeZone: string | null;
  plans: PlanBody[];
  comingUp: PlanBody[];
  earlier: PlanBody[];
};

async function soon(userId: string, query = '', app = NEW_APP) {
  as(userId);
  const response = await soonRoute.GET(request(`/api/v1/me/phone/soon${query}`, { app }), ctx({}));
  return { status: response.status, body: (await response.json()) as SoonBody };
}

async function storedPlans(userId: string) {
  return db.select().from(plans).where(eq(plans.userId, userId));
}

async function insertPlan(
  story: Story,
  over: Partial<typeof plans.$inferInsert> = {},
  people: string[] = []
) {
  // The beat it came from: one per playthrough, its ending, so it is never an open turn.
  let turnId = endings.get(story.sessionId);
  if (!turnId) {
    const [turn] = await db
      .insert(storyTurns)
      .values({ sessionId: story.sessionId, turnOrder: 900, narrativeContent: 'x', isEnding: true })
      .returning({ id: storyTurns.id });
    turnId = turn.id;
    endings.set(story.sessionId, turnId);
  }
  const [row] = await db
    .insert(plans)
    .values({
      userId: story.userId,
      storylineId: story.storylineId,
      sessionId: story.sessionId,
      turnId,
      source: 'consequence',
      status: 'planned',
      title: 'study session',
      localDate: addDays(localDate(new Date(), NY), 3),
      timeZone: NY,
      ...over,
    })
    .returning({ id: plans.id });
  if (people.length) {
    await db.insert(planPeople).values(people.map((personId) => ({ planId: row.id, personId })));
  }
  return row.id;
}

const endings = new Map<string, string>();

async function drain() {
  await Promise.allSettled(afterWork.splice(0));
}

async function wipe() {
  await drain();
  await db.delete(users).where(inArray(users.clerkId, EVERYONE));
  if (GUESTS.length) await db.delete(users).where(inArray(users.id, GUESTS.splice(0)));
}

let admin: string;
let player: string;

beforeEach(async () => {
  await wipe();
  fake.calls.length = 0;
  env.PHONE_APPS = 'admins';
  writesInvite = true;
  admin = await makeUser(ADMIN, 'admin');
  player = await makeUser(PLAYER, 'player');
});

afterAll(wipe);

describe('the time zone header', () => {
  const zoneOf = async (userId: string) =>
    (await db.select({ z: users.timeZone }).from(users).where(eq(users.id, userId)))[0]?.z;

  it('is stored on the account when it is a valid IANA name', async () => {
    const id = await makeUser(PARTNER, 'player', null);
    as(id);
    const response = await meRoute.GET(request('/api/me', { zone: 'Europe/London' }));
    expect(response.status).toBe(200);
    expect(await zoneOf(id)).toBe('Europe/London');
    // Any route through `withUser` keeps it too, and a change replaces it.
    await soonRoute.GET(request('/api/v1/me/phone/soon', { zone: 'Asia/Tokyo' }), ctx({}));
    expect(await zoneOf(id)).toBe('Asia/Tokyo');
    // Kept in its canonical spelling.
    await meRoute.GET(request('/api/me', { zone: 'america/chicago' }));
    expect(await zoneOf(id)).toBe('America/Chicago');
  });

  it('is ignored, never refused, when it is missing or not a zone', async () => {
    for (const zone of [undefined, '', 'Mars/Olympus', '+05:00', 'x'.repeat(80)]) {
      as(admin);
      const response = await meRoute.GET(request('/api/me', { zone }));
      expect(response.status).toBe(200);
      const viaRoute = await soonRoute.GET(
        request('/api/v1/me/phone/soon', { zone, app: NEW_APP }),
        ctx({})
      );
      expect(viaRoute.status).toBe(200);
      expect(await zoneOf(admin)).toBe(NY);
    }
  });

  it('is never kept for a guest', async () => {
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUESTS.push(guest.id);
    as(guest.id);
    await meRoute.GET(request('/api/me', { zone: 'Europe/London' }));
    expect(await zoneOf(guest.id)).toBeNull();
  });
});

describe('a calendar invite in a beat', () => {
  it('is written for the new app, on the real coming date in the player’s zone, with acts', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    const call = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)!;
    expect(call.promptName).toBe('turn.generate.phone_apps');
    expect(call.prompt).toContain('## Calendar invites');

    expect(turn.surfaces).toEqual([
      {
        type: 'calendar_invite',
        from: { id: story.maya.personId, name: 'Maya', isSelf: false },
        title: "party at maya's",
        date: comingSaturday(),
        time: '21:00',
        timeLabel: '9:00 pm',
        place: "maya's place",
        note: 'bring snacks or bring vibes',
        // Only who the player has met: Nessa, never Michael.
        going: [{ id: story.nessa.personId, name: 'Nessa', isSelf: false }],
        clockTime: '1:47',
      },
    ]);
    expect(turn.choices.map((c) => c.act)).toEqual([
      { type: 'calendar_accept', surface: 0 },
      { type: 'calendar_decline', surface: 0 },
      null,
    ]);
  });

  it('is never written for an older app, a request without the header, or a player not covered', async () => {
    const story = await seedStory(admin);
    for (const app of [OLD_APP, undefined]) {
      const turn = await writeBeat(story, app);
      const call = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)!;
      expect(call.promptName).toBe('turn.generate');
      expect(call.prompt).not.toContain('calendar');
      expect(JSON.stringify(turn)).not.toContain('calendar');
      await answer(story, turn, 0, app);
    }
    const theirs = await seedStory(player);
    await writeBeat(theirs, NEW_APP);
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('turn.generate');
  });

  it('is sent to an older app without the invite and without acts, on every route', async () => {
    const story = await seedStory(admin);
    const written = await writeBeat(story, NEW_APP);
    // The same beat, read again by an older app.
    const resumed = await writeBeat(story, OLD_APP);
    expect(resumed.id).toBe(written.id);
    expect(resumed.surfaces).toEqual([]);
    expect(resumed.choices.map((c) => c.act)).toEqual([null, null, null]);
    as(admin);
    const session = await sessionRoute.GET(
      request(`/api/v1/sessions/${story.sessionId}`, { app: OLD_APP }),
      ctx({ sessionId: story.sessionId })
    );
    expect(JSON.stringify(await session.json())).not.toContain('calendar');
    const answered = await answer(story, written, 0, OLD_APP);
    expect(JSON.stringify(answered)).not.toContain('calendar');
  });

  it('goes on the calendar when the player accepts, in the answer itself', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    await answer(story, turn, 0, NEW_APP);

    const [stored] = await storedPlans(admin);
    expect(stored).toMatchObject({
      source: 'invite',
      status: 'accepted',
      title: "party at maya's",
      localDate: comingSaturday(),
      localTime: '21:00',
      timeZone: NY,
      approximate: false,
      fromPersonId: story.maya.personId,
      turnId: turn.id,
      sessionId: story.sessionId,
    });
    expect(stored.startsAt).toBeInstanceOf(Date);

    const { body } = await soon(admin);
    expect(body.comingUp).toEqual([
      expect.objectContaining({
        title: "party at maya's",
        date: comingSaturday(),
        status: 'accepted',
        source: 'invite',
        from: expect.objectContaining({ name: 'Maya' }),
        people: [
          expect.objectContaining({ name: 'Maya' }),
          expect.objectContaining({ name: 'Nessa' }),
        ],
        story: {
          storylineId: story.storylineId,
          sessionId: story.sessionId,
          title: 'The spare key',
          ended: false,
        },
        faded: false,
      }),
    ]);
    // The month it's in shows it too.
    const { body: month } = await soon(admin, `?month=${comingSaturday().slice(0, 7)}`);
    expect(month.plans.map((p) => p.title)).toEqual(["party at maya's"]);
  });

  it('is kept as declined, and never shown, when the player says no', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    await answer(story, turn, 1, NEW_APP);
    expect((await storedPlans(admin)).map((p) => [p.source, p.status])).toEqual([
      ['invite', 'declined'],
    ]);
    const { body } = await soon(admin);
    expect([...body.plans, ...body.comingUp, ...body.earlier]).toEqual([]);
  });

  it('does nothing for a choice without an act, or an act with no invite to act on', async () => {
    const story = await seedStory(admin);
    await answer(story, await writeBeat(story, NEW_APP), 2, NEW_APP);
    writesInvite = false;
    const plain = await writeBeat(story, NEW_APP);
    expect(plain.choices.map((c) => c.act)).toEqual([null, null]);
    await answer(story, plain, 1, NEW_APP);
    expect(await storedPlans(admin)).toEqual([]);
  });

  /** Rewrites one field of a beat's stored invite, as if it had been written so. */
  const setInvite = (turnId: string, field: string, value: string) =>
    db.execute(
      sql`update turn_surfaces set payload = jsonb_set(payload, ${`{${field}}`}::text[], to_jsonb(${value}::text)) where turn_id = ${turnId}`
    );

  it('adds nothing for an invite answered after its day has gone by', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    await setInvite(turn.id, 'date', '2020-01-04');
    await answer(story, turn, 0, NEW_APP);
    expect(await storedPlans(admin)).toEqual([]);
  });

  it('keeps the answer when the act fails: it costs only the plan', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    // A zone the date maths refuses makes the act throw.
    await setInvite(turn.id, 'timeZone', 'Mars/Olympus');
    await answer(story, turn, 0, NEW_APP);
    const [answered] = await db.select().from(storyTurns).where(eq(storyTurns.id, turn.id));
    expect(answered.selectedChoiceId).toBe(turn.choices[0].id);
    expect(await storedPlans(admin)).toEqual([]);
  });

  it('applies the act whichever app answers, and only once', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    await answer(story, turn, 0, OLD_APP);
    // A retry of the same answer is reconciled, and adds nothing.
    await answer(story, turn, 0, NEW_APP);
    expect((await storedPlans(admin)).map((p) => p.status)).toEqual(['accepted']);
  });
});

describe('plans from the consequence step', () => {
  let planned = [] as Array<Record<string, unknown>>;
  fake.register(lifePlansConsequencePrompt, ({ vars }) => {
    const id = (name: string) => vars.storyline.characters.find((c) => c.name === name)!.id;
    return {
      events: [],
      contextEntries: [],
      relationshipStates: [],
      standing: [],
      aboutReader: NOTHING_ABOUT_THE_READER,
      plans: planned.map((plan) => ({
        ...plan,
        peopleCharacterIds: (plan.people as string[]).map((name) => shortId(id(name))),
      })),
    };
  });
  const plan = (over: Record<string, unknown> = {}) => ({
    title: 'study session',
    day: 'tomorrow',
    weekday: null,
    inDays: null,
    month: null,
    dayOfMonth: null,
    time: '16:00',
    place: 'the library',
    people: ['Maya', 'Michael'],
    ...over,
  });

  async function decide(story: Story) {
    writesInvite = false;
    const turn = await generateTurn(story.userId, story.sessionId, {
      generator: fake,
      phoneApps: true,
    });
    await sessions.answerTurn(story.userId, turn.id, turn.choices[0].id);
    await generateConsequences(story.userId, turn.id, { generator: fake });
    const [answered] = await db
      .select({ respondedAt: storyTurns.respondedAt })
      .from(storyTurns)
      .where(eq(storyTurns.id, turn.id));
    return { turnId: turn.id, answeredAt: answered.respondedAt! };
  }

  it('stores a plan the decision made, dated in code in the player’s zone, with only met people', async () => {
    planned = [plan(), plan({ title: 'the gig', day: 'weekday', weekday: 'saturday', time: null })];
    const story = await seedStory(admin);
    const { turnId, answeredAt } = await decide(story);
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('consequence.life.plans');
    expect(fake.foregroundCalls.at(-1)!.prompt).toContain('## Plans');

    const stored = await storedPlans(admin);
    const today = localDate(answeredAt, NY);
    expect(
      stored.map((p) => [
        p.title,
        p.source,
        p.status,
        p.localDate,
        p.localTime,
        p.timeZone,
        p.turnId,
      ])
    ).toEqual(
      expect.arrayContaining([
        ['study session', 'consequence', 'planned', addDays(today, 1), '16:00', NY, turnId],
        ['the gig', 'consequence', 'planned', comingSaturday(), null, NY, turnId],
      ])
    );
    const people = await db
      .select({ personId: planPeople.personId })
      .from(planPeople)
      .innerJoin(plans, eq(plans.id, planPeople.planId))
      .where(and(eq(plans.userId, admin), eq(plans.title, 'study session')));
    expect(people).toEqual([{ personId: story.maya.personId }]);
  });

  it('dates it in UTC, marked approximate, when no time zone has been sent', async () => {
    planned = [plan()];
    await db.update(users).set({ timeZone: null }).where(eq(users.id, admin));
    const story = await seedStory(admin);
    await decide(story);
    expect((await storedPlans(admin)).map((p) => [p.timeZone, p.approximate])).toEqual([
      ['UTC', true],
    ]);
    const { body } = await soon(admin);
    expect(body.timeZone).toBeNull();
    expect(body.comingUp[0].approximate).toBe(true);
  });

  it('is asked only of a player with phone apps: everyone else gets the life prompt as it was', async () => {
    planned = [plan()];
    env.PHONE_APPS = 'off';
    const story = await seedStory(admin);
    await decide(story);
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('consequence.life');
    expect(await storedPlans(admin)).toEqual([]);
  });

  it('never asks for plans on an invite’s beat: its answer is the plan, once', async () => {
    planned = [plan({ title: "party at maya's", day: 'weekday', weekday: 'saturday' })];
    const story = await seedStory(admin);
    writesInvite = true;
    const turn = await generateTurn(admin, story.sessionId, { generator: fake, phoneApps: true });
    await sessions.answerTurn(admin, turn.id, turn.choices[0].id);
    await generateConsequences(admin, turn.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('consequence.life');
    expect((await storedPlans(admin)).map((p) => [p.source, p.status])).toEqual([
      ['invite', 'accepted'],
    ]);
  });

  it('never stores the same plan twice in one story', async () => {
    planned = [plan()];
    const story = await seedStory(admin);
    await decide(story);
    await decide(story);
    expect((await storedPlans(admin)).map((p) => p.title)).toEqual(['study session']);
  });
});

describe('GET /api/v1/me/phone/soon', () => {
  it('shows the month, coming up and earlier, with past events from ended stories faded', async () => {
    const today = localDate(new Date(), NY);
    const going = await seedStory(admin, 'The spare key');
    const ended = await seedStory(admin, 'The move');
    await db
      .update(storylineSessions)
      .set({ endedAt: new Date() })
      .where(eq(storylineSessions.id, ended.sessionId));
    await insertPlan(going, { title: 'brunch', localDate: addDays(today, 2) });
    await insertPlan(going, { title: 'study group', localDate: addDays(today, -3) });
    await insertPlan(ended, { title: "nessa's birthday dinner", localDate: addDays(today, -9) });
    await insertPlan(ended, {
      title: 'said no',
      localDate: addDays(today, 4),
      status: 'declined',
      source: 'invite',
    });

    const { status, body } = await soon(admin);
    expect(status).toBe(200);
    expect(body.today).toBe(today);
    expect(body.month).toBe(today.slice(0, 7));
    expect(body.timeZone).toBe(NY);
    expect(body.comingUp.map((p) => p.title)).toEqual(['brunch']);
    expect(body.earlier.map((p) => [p.title, p.status, p.faded, p.story.title])).toEqual([
      ['study group', 'past', false, 'The spare key'],
      ["nessa's birthday dinner", 'past', true, 'The move'],
    ]);
    // A past plan is stored as past, once, and stays.
    const stored = await storedPlans(admin);
    expect(
      stored
        .filter((p) => p.status === 'past')
        .map((p) => p.title)
        .sort()
    ).toEqual(["nessa's birthday dinner", 'study group']);
  });

  it('shows another month when asked, and refuses one that is not a month', async () => {
    const story = await seedStory(admin);
    await insertPlan(story, { title: 'new year', localDate: '2031-01-01' });
    const { body } = await soon(admin, '?month=2031-01');
    expect(body.month).toBe('2031-01');
    expect(body.plans.map((p) => p.title)).toEqual(['new year']);
    expect((await soon(admin, '?month=2031-1')).status).toBe(400);
    expect((await soon(admin, '?month=garbage')).status).toBe(400);
  });

  it('leaves out a plan naming someone the player has not met yet', async () => {
    const story = await seedStory(admin);
    await insertPlan(story, { title: "michael's offer" });
    await insertPlan(story, { title: "maya's party" }, [story.maya.personId]);
    const { body } = await soon(admin);
    expect(body.comingUp.map((p) => p.title)).toEqual(["maya's party"]);
  });

  it('shows a story for two only from the player’s own side', async () => {
    const partner = await makeUser(PARTNER, 'admin');
    const mine = await seedStory(admin);
    const theirs = await seedStory(partner);
    await db.insert(duets).values({
      premise: 'two sides of one night',
      sideAUserId: admin,
      sideBUserId: partner,
      sideAStorylineId: mine.storylineId,
      sideBStorylineId: theirs.storylineId,
      sideAPartnerCharacterId: mine.maya.characterId,
      sideBPartnerCharacterId: theirs.maya.characterId,
      sideAPartnerIndex: 1,
      sideBPartnerIndex: 1,
      sideAName: 'Blossom',
      sideBName: 'Maya',
    });
    await answer(theirs, await writeBeat(theirs, NEW_APP), 0, NEW_APP);
    await insertPlan(mine, { title: 'mine' });
    const { body } = await soon(admin);
    expect(body.comingUp.map((p) => p.title)).toEqual(['mine']);
    expect((await soon(partner)).body.comingUp.map((p) => p.title)).toEqual(["party at maya's"]);
  });

  it('is empty for a guest and for a player the switch does not cover', async () => {
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUESTS.push(guest.id);
    const guestStory = await seedStory(guest.id);
    // A guest is never written an invite, from any app.
    await writeBeat(guestStory, NEW_APP);
    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('turn.generate');
    await insertPlan(guestStory);
    const { body } = await soon(guest.id);
    expect([...body.plans, ...body.comingUp, ...body.earlier]).toEqual([]);

    const story = await seedStory(player);
    await insertPlan(story);
    expect((await soon(player)).body.comingUp).toEqual([]);
    env.PHONE_APPS = 'on';
    expect((await soon(player)).body.comingUp).toHaveLength(1);
  });
});

describe('deleting', () => {
  it('a story takes its plans with it', async () => {
    const story = await seedStory(admin);
    await insertPlan(story);
    const [template] = await db
      .insert(storyTemplates)
      .values({
        origin: 'chatgpt',
        userId: admin,
        status: 'ready',
        content: SEED_STORIES['summer-shift'],
      })
      .returning({ id: storyTemplates.id });
    await db
      .update(storylinesTable)
      .set({ templateId: template.id })
      .where(eq(storylinesTable.id, story.storylineId));
    expect(await storedPlans(admin)).toHaveLength(1);
    expect(await deleteStory(admin, template.id)).toBe(true);
    expect(await storedPlans(admin)).toEqual([]);
  });

  it('the account takes every plan and who was on it', async () => {
    const story = await seedStory(admin);
    const id = await insertPlan(story, {}, [story.maya.personId]);
    await purgeUsersByEmail(`${ADMIN}@soon.local`);
    expect(await db.select().from(plans).where(eq(plans.id, id))).toEqual([]);
    expect(await db.select().from(planPeople).where(eq(planPeople.planId, id))).toEqual([]);
  });
});
