import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

/**
 * tab, the phone's bank (phone apps, phase 2), through the real handlers
 * against a real database and the fake model: who the writer offers money to,
 * what an older app is sent, paying and declining through `/answer`, the
 * balance never going below $0, and tab's history across stories, people
 * unmet, stories for two, guests and deletion.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      PHONE_APPS: 'admins',
      LIFE_STATE: 'off',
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
const tracked = vi.hoisted(() => [] as Array<{ name: string; properties: unknown }>);
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return {
    ...actual,
    track: vi.fn(async (_userId: string, event: { name: string; properties: unknown }) => {
      tracked.push(event);
    }),
  };
});

const { env: realEnv } = await import('@/env');
const env = realEnv as { PHONE_APPS: 'admins' | 'on' | 'off' };
const { db } = await import('@/index');
const {
  duets,
  plans,
  storyTemplates,
  storylines: storylinesTable,
  storyTurns,
  turnChoices,
  turnSurfaces,
  users,
} = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const timeline = await import('@/lib/services/timeline/timeline.service');
const { generateTurn } = await import('@/lib/services/generation/turns.service');
const { getGenerator } = await import('@/lib/ai');
const { turnPhoneAppsPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { purgeUsersByEmail } = await import('@/lib/services/users/users.writer');
const { deleteStory } = await import('@/lib/services/chatgpt/chatgpt.service');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { STARTING_BALANCE_CENTS } = await import('@/lib/phone/tab/ledger');
const { insertPlan } = await import('@/lib/phone/soon/plans');
const { addDays, localDate } = await import('@/lib/phone/soon/dates');

const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const tabRoute = await import('@/app/api/v1/me/phone/tab/route');

const ADMIN = 'user_tab_admin';
const PLAYER = 'user_tab_player';
const PARTNER = 'user_tab_partner';
const EVERYONE = [ADMIN, PLAYER, PARTNER];
const GUESTS: string[] = [];

const NEW_APP = 'ios/1.2 (49)';
const OLD_APP = 'ios/1.1 (48)';

const request = (
  path: string,
  init: { method?: string; app?: string; body?: unknown; stream?: boolean } = {}
) => {
  const headers: Record<string, string> = {};
  if (init.app) headers['x-bramble-client'] = init.app;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.stream) headers.accept = 'text/event-stream';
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
  nessa: { personId: string; characterId: string };
  michael: { personId: string; characterId: string };
};

/** A story with Nessa met from the first beat, and Michael only much later. */
async function seedStory(
  userId: string,
  over: { title?: string; nessaPersonId?: string } = {}
): Promise<Story> {
  const storyline = await storylines.createStoryline(userId, {
    title: over.title ?? 'Pizza night',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const nessaId = over.nessaPersonId ?? (await persons.createPerson(userId, { name: 'Nessa' })).id;
  const michael = await persons.createPerson(userId, { name: 'Michael' });
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, nessaId);
  const d = await storylines.castCharacter(userId, storyline.id, michael.id);
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They split a pizza.',
    participantCharacterIds: [a.id, b.id],
  });
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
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
    nessa: { personId: nessaId, characterId: b.id },
    michael: { personId: michael.id, characterId: d.id },
  };
}

async function makeUser(clerkId: string, role: 'admin' | 'player') {
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@tab.local`, role })
    .returning({ id: users.id });
  return user.id;
}

/** What the phone-apps writer writes next: money in tab, or (null) a plain beat. */
type Money = {
  kind: 'received' | 'sent' | 'request' | 'purchase';
  amount: number;
  note?: string;
  merchant?: string;
  what?: string;
  when?: string;
  with?: 'Nessa' | 'Michael';
};
let money: Money | null = { kind: 'request', amount: 18 };
const fake = getGenerator() as import('@/lib/ai').FakeGenerator;
fake.register(turnPhoneAppsPrompt, ({ vars }) => {
  const person = vars.storyline.characters.find((c) => c.name === (money?.with ?? 'Nessa'));
  const isRequest = money?.kind === 'request';
  return {
    isEnding: false,
    headline: money ? 'Your phone lights up with tab.' : 'Everything goes quiet.',
    surfaceKind: money ? ('bank_transaction' as const) : ('none' as const),
    clockTime: money ? '1:41' : null,
    dateLabel: null,
    notifications: [],
    bankKind: money?.kind ?? null,
    bankCharacterId:
      money && money.kind !== 'purchase' ? shortId(person?.id ?? 'nobody-at-all') : null,
    bankMerchant: money?.kind === 'purchase' ? (money.merchant ?? 'corner deli') : null,
    bankAmount: money?.amount ?? null,
    bankNote: money ? (money.note ?? '🍕 pizza night') : null,
    bankWhat: money?.what ?? null,
    bankWhen: money?.when ?? null,
    // soon's fields, which the phone-apps writer has too: no invite here.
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
    inviteGoingCharacterIds: [],
    narrative: 'You look at it for a second.',
    replyLater: 'none' as const,
    blockedByCharacterId: null,
    choices: [
      {
        label: 'Pay her back',
        description: null,
        reply: null,
        act: isRequest ? ('bank_pay' as const) : ('none' as const),
      },
      {
        label: 'Not right now',
        description: null,
        reply: null,
        act: isRequest ? ('bank_decline' as const) : ('none' as const),
      },
      { label: 'Text her', description: null, reply: 'omw', act: 'none' as const },
    ],
  };
});

const lastPrompt = () =>
  fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)!;

type Choice = { id: string; label: string; act: { type: string; surface: number } | null };
type TurnBody = {
  turn: { id: string; surfaces: Array<Record<string, unknown>>; choices: Choice[] };
};

async function writeBeat(story: Story, app?: string): Promise<TurnBody['turn']> {
  as(story.userId);
  const response = await turnRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/turn`, { method: 'POST', app }),
    ctx({ sessionId: story.sessionId })
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as TurnBody).turn;
}

async function answer(story: Story, turnId: string, choiceId: string, app?: string) {
  as(story.userId);
  const response = await answerRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/answer`, {
      method: 'POST',
      app,
      body: { turnId, choiceId },
    }),
    ctx({ sessionId: story.sessionId })
  );
  await drain();
  return { status: response.status, body: (await response.json()) as TurnBody };
}

/** Writes a beat and picks the choice at `pick`. */
async function play(story: Story, pick = 2, app = NEW_APP) {
  const turn = await writeBeat(story, app);
  const answered = await answer(story, turn.id, turn.choices[pick].id, app);
  expect(answered.status).toBe(200);
  return turn;
}

type TabBody = {
  balance: { cents: number; label: string } | null;
  activity: Array<{
    id: string;
    kind: string;
    status: string;
    person: { id: string; name: string } | null;
    merchant: string | null;
    note: string;
    what: string | null;
    eventLabel: string | null;
    amount: { cents: number; label: string };
    change: { cents: number; label: string } | null;
    plan: unknown;
    storylineId: string;
    turnId: string;
    settledAt: string | null;
  }>;
  truncated: boolean;
};

async function tab(userId: string, app = NEW_APP): Promise<TabBody> {
  as(userId);
  const response = await tabRoute.GET(request('/api/v1/me/phone/tab', { app }), ctx({}));
  expect(response.status).toBe(200);
  return (await response.json()) as TabBody;
}

async function storedTypes(sessionId: string) {
  const rows = await db
    .select({ type: turnSurfaces.type })
    .from(turnSurfaces)
    .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
    .where(eq(storyTurns.sessionId, sessionId));
  return rows.map((r) => r.type);
}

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
  tracked.length = 0;
  env.PHONE_APPS = 'admins';
  money = { kind: 'request', amount: 18 };
  admin = await makeUser(ADMIN, 'admin');
  player = await makeUser(PLAYER, 'player');
});

afterAll(wipe);

describe('who the writer offers tab to', () => {
  it('offers it with DMs, told the balance, to a player covered on an app that shows it', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);

    expect(lastPrompt().promptName).toBe('turn.generate.phone_apps');
    expect(lastPrompt().prompt).toContain('## tab');
    expect(lastPrompt().prompt).toContain('Their balance is $241.60.');
    expect(turn.surfaces).toEqual([
      {
        type: 'bank_transaction',
        kind: 'request',
        person: { id: story.nessa.personId, name: 'Nessa', isSelf: false },
        merchant: null,
        amount: { cents: 1800, label: '$18.00' },
        note: '🍕 pizza night',
        what: null,
        eventLabel: null,
        clockTime: '1:41',
        dateLabel: null,
      },
    ]);
    expect(turn.choices.map((c) => c.act)).toEqual([
      { type: 'bank_pay', surface: 0 },
      { type: 'bank_decline', surface: 0 },
      null,
    ]);
    expect(tracked).toContainEqual({
      name: 'tab_transaction_written',
      properties: { kind: 'request', fitted: false, acts: 2 },
    });
  });

  it('never offers it to an older app, a request that does not say, or a player not covered', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(admin);
    for (const app of [OLD_APP, undefined]) {
      const turn = await writeBeat(story, app);
      expect(lastPrompt().promptName).toBe('turn.generate');
      expect(lastPrompt().prompt).not.toContain('## tab');
      expect(JSON.stringify(turn)).not.toContain('bank_');
      await answer(story, turn.id, turn.choices[0].id, app);
    }
    env.PHONE_APPS = 'admins';
    const theirs = await seedStory(player);
    await play(theirs, 0, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate');
    env.PHONE_APPS = 'off';
    await play(story, 0, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate');
    expect(await storedTypes(story.sessionId)).not.toContain('bank_transaction');
    expect(await storedTypes(theirs.sessionId)).not.toContain('bank_transaction');
  });

  it('is never asked for by the server’s own beats (the reply sweep, the next story)', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(admin);
    await generateTurn(admin, story.sessionId, { generator: fake });
    expect(lastPrompt().promptName).toBe('turn.generate');
  });

  it('never writes money with someone the reader has not met', async () => {
    money = { kind: 'request', amount: 18, with: 'Michael' };
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    expect(turn.surfaces).toEqual([]);
    // And with nothing to act on, no choice acts.
    expect(turn.choices.map((c) => c.act)).toEqual([null, null, null]);
    const stored = await db
      .select({ act: turnChoices.act })
      .from(turnChoices)
      .where(eq(turnChoices.turnId, turn.id));
    expect(stored.map((c) => c.act)).toEqual([null, null, null]);
  });

  it('never writes drinking, gambling or debt', async () => {
    money = { kind: 'request', amount: 18, note: '🍺 beers from the bar' };
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    expect(turn.surfaces).toEqual([]);
  });
});

describe('an older app on a story with money in it', () => {
  it('is sent the beat without it, and never an act, from every route', async () => {
    const story = await seedStory(admin);
    const open = await writeBeat(story, NEW_APP);
    expect(open.surfaces[0].type).toBe('bank_transaction');

    as(admin);
    const session = await sessionRoute.GET(
      request(`/api/v1/sessions/${story.sessionId}`, { app: OLD_APP }),
      ctx({ sessionId: story.sessionId })
    );
    const body = await session.json();
    expect(JSON.stringify(body)).not.toContain('bank_');
    expect(body.session.turn.surfaces).toEqual([]);
    expect(body.session.turn.choices.map((c: Choice) => c.act)).toEqual([null, null, null]);

    const resumed = await writeBeat(story, OLD_APP);
    expect(resumed.id).toBe(open.id);
    expect(JSON.stringify(resumed)).not.toContain('bank_');

    // Answered from the older app, the pick still pays: the bank is the story.
    const answered = await answer(story, open.id, open.choices[0].id, OLD_APP);
    expect(answered.status).toBe(200);
    expect(JSON.stringify(answered.body)).not.toContain('bank_');
    expect((await tab(admin)).balance!.cents).toBe(STARTING_BALANCE_CENTS - 1800);
  });

  it('is never streamed it, while the new app is streamed it whole', async () => {
    async function stream(story: Story, app: string) {
      as(story.userId);
      const response = await turnRoute.POST(
        request(`/api/v1/sessions/${story.sessionId}/turn`, { method: 'POST', app, stream: true }),
        ctx({ sessionId: story.sessionId })
      );
      return (await response.text())
        .split('\n\n')
        .filter((block) => block.startsWith('event: '))
        .map((block) => {
          const [event, data] = block.split('\n');
          return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
        });
    }
    const story = await seedStory(admin);
    const events = await stream(story, NEW_APP);
    const drafts = events.filter((e) => e.event === 'draft').map((e) => e.data);
    expect(drafts.some((d) => d.kind === 'bank_transaction')).toBe(true);
    const withMoney = drafts.filter((d) => d.surfaces.length > 0);
    expect(withMoney.length).toBeGreaterThan(0);
    for (const draft of withMoney) {
      expect(draft.surfaces).toEqual([
        expect.objectContaining({
          type: 'bank_transaction',
          amount: { cents: 1800, label: '$18.00' },
        }),
      ]);
    }

    env.PHONE_APPS = 'on';
    const other = await seedStory(admin, { title: 'Another night' });
    // Answer the open beat first, so the old app gets a fresh one.
    const old = await stream(other, OLD_APP);
    expect(old.some((e) => e.event === 'done')).toBe(true);
    expect(JSON.stringify(old)).not.toContain('bank_');
  });
});

describe('choices that act in tab, through /answer', () => {
  it('pays a request: the balance moves once, however often the answer is sent', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    expect((await tab(admin)).activity).toEqual([
      expect.objectContaining({ kind: 'request', status: 'open', change: null, settledAt: null }),
    ]);

    const first = await answer(story, turn.id, turn.choices[0].id, NEW_APP);
    expect(first.status).toBe(200);
    expect(first.body.turn.choices[0].act).toEqual({ type: 'bank_pay', surface: 0 });
    const paid = await tab(admin);
    expect(paid.balance).toEqual({
      cents: STARTING_BALANCE_CENTS - 1800,
      label: '$223.60',
    });
    expect(paid.activity).toEqual([
      expect.objectContaining({
        kind: 'request',
        status: 'paid',
        person: expect.objectContaining({ name: 'Nessa' }),
        amount: { cents: 1800, label: '$18.00' },
        change: { cents: -1800, label: '−$18.00' },
        turnId: turn.id,
        storylineId: story.storylineId,
      }),
    ]);

    // A retry of the same answer (a lost response) is the same answer.
    for (let i = 0; i < 3; i++) {
      expect((await answer(story, turn.id, turn.choices[0].id, NEW_APP)).status).toBe(200);
    }
    // A different choice is a real conflict, and changes nothing.
    expect((await answer(story, turn.id, turn.choices[1].id, NEW_APP)).status).toBe(409);
    expect(await tab(admin)).toEqual(paid);
    expect(tracked.filter((e) => e.name === 'tab_request_answered')).toEqual([
      { name: 'tab_request_answered', properties: { outcome: 'paid' } },
    ]);
  });

  it('declines a request: marked declined, the balance untouched', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);
    await answer(story, turn.id, turn.choices[1].id, NEW_APP);
    const after = await tab(admin);
    expect(after.balance!.cents).toBe(STARTING_BALANCE_CENTS);
    expect(after.activity).toEqual([expect.objectContaining({ status: 'declined', change: null })]);
    expect(tracked).toContainEqual({
      name: 'tab_request_answered',
      properties: { outcome: 'declined' },
    });
  });

  it('leaves a request answered any other way declined', async () => {
    const story = await seedStory(admin);
    await play(story, 2);
    expect((await tab(admin)).activity[0]).toMatchObject({ status: 'declined', change: null });
    expect(tracked).toContainEqual({
      name: 'tab_request_answered',
      properties: { outcome: 'other' },
    });
  });

  it('moves money in and out with the beats that carry it', async () => {
    const story = await seedStory(admin);
    money = { kind: 'received', amount: 20, note: '🚕 cab home' };
    await play(story);
    money = { kind: 'sent', amount: 12, note: '☕ owed you one' };
    await play(story);
    money = {
      kind: 'purchase',
      amount: 48,
      merchant: 'the paper moons',
      note: '🎟️ finally!!',
      what: '2 tickets · ferry hall',
      when: 'tue, dec 15, 8 pm',
    };
    await play(story);
    const { balance, activity } = await tab(admin);
    expect(balance!.cents).toBe(STARTING_BALANCE_CENTS + 2000 - 1200 - 4800);
    // Newest first.
    expect(activity.map((a) => [a.kind, a.change?.label])).toEqual([
      ['purchase', '−$48.00'],
      ['sent', '−$12.00'],
      ['received', '+$20.00'],
    ]);
    expect(activity[0]).toMatchObject({
      person: null,
      merchant: 'the paper moons',
      what: '2 tickets · ferry hall',
      eventLabel: 'tue, dec 15, 8 pm',
      plan: null,
    });
  });
});

describe('a ticket and its plan in soon', () => {
  const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  /** A day `ahead` days on (UTC), as a plan stores it and a ticket's label says it. */
  const day = (ahead: number) => {
    const date = addDays(localDate(new Date(), 'UTC'), ahead);
    const [, m, d] = date.split('-').map(Number);
    return { date, label: `${MONTHS[m - 1]} ${d}, 8 pm` };
  };
  const ticket = (label: string | undefined): Money => ({
    kind: 'purchase',
    amount: 48,
    merchant: 'the paper moons',
    note: '🎟️ finally!!',
    what: '2 tickets · ferry hall',
    when: label,
  });
  const plan = (
    story: Story,
    turnId: string,
    over: { date: string; title: string; status?: 'accepted' | 'planned' | 'declined' }
  ) =>
    insertPlan(db, {
      userId: story.userId,
      storylineId: story.storylineId,
      sessionId: story.sessionId,
      turnId,
      source: over.status === 'planned' ? 'consequence' : 'invite',
      status: over.status ?? 'accepted',
      title: over.title,
      place: null,
      note: null,
      fromPersonId: null,
      date: over.date,
      time: '20:00',
      timeZone: 'UTC',
      approximate: false,
      personIds: [story.nessa.personId],
    });

  it('links a ticket bought for a plan already in the story', async () => {
    const story = await seedStory(admin);
    money = null;
    const invite = await play(story);
    const gig = day(10);
    const planId = await plan(story, invite.id, { date: gig.date, title: 'gig with nessa' });

    money = ticket(gig.label);
    await play(story);
    expect((await tab(admin)).activity[0].plan).toEqual({
      id: planId,
      title: 'gig with nessa',
      date: gig.date,
    });
  });

  it('links the plan the decision on the ticket’s beat made', async () => {
    const story = await seedStory(admin);
    // No day on the ticket, and nothing in common but the beat.
    money = ticket(undefined);
    const bought = await play(story);
    expect((await tab(admin)).activity[0].plan).toBeNull();

    const planId = await plan(story, bought.id, {
      date: day(3).date,
      title: 'night out',
      status: 'planned',
    });
    expect((await tab(admin)).activity[0].plan).toMatchObject({ id: planId, title: 'night out' });
  });

  it('links an invite accepted after the tickets were bought, for their day', async () => {
    const story = await seedStory(admin);
    const gig = day(12);
    money = ticket(gig.label);
    await play(story);
    money = null;
    const invite = await play(story);
    const planId = await plan(story, invite.id, { date: gig.date, title: 'gig with nessa' });
    expect((await tab(admin)).activity.find((a) => a.kind === 'purchase')!.plan).toMatchObject({
      id: planId,
    });
  });

  it('is null with no plan for it: none, another day, or an invite said no to', async () => {
    const story = await seedStory(admin);
    money = null;
    const invite = await play(story);
    await plan(story, invite.id, { date: day(11).date, title: 'gig with nessa' });
    await plan(story, invite.id, { date: day(10).date, title: 'gig', status: 'declined' });

    money = ticket(day(10).label);
    await play(story);
    expect((await tab(admin)).activity[0].plan).toBeNull();
    const stored = await db
      .select({ payload: turnSurfaces.payload })
      .from(turnSurfaces)
      .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
      .where(eq(storyTurns.sessionId, story.sessionId));
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((row) => (row.payload as { planId?: unknown }).planId == null)).toBe(true);
  });

  it('never links a ticket on a beat that was set aside: it is in no history, and nobody’s', async () => {
    const story = await seedStory(admin);
    money = null;
    await play(story);
    const gig = day(12);
    money = ticket(gig.label);
    // The ticket's beat, left open and set aside for a text the server wrote.
    const left = await writeBeat(story, NEW_APP);
    await db.update(storyTurns).set({ setAsideAt: new Date() }).where(eq(storyTurns.id, left.id));
    money = null;
    const invite = await play(story);
    await plan(story, invite.id, { date: gig.date, title: 'gig with nessa' });

    const [stored] = await db
      .select({ payload: turnSurfaces.payload })
      .from(turnSurfaces)
      .where(and(eq(turnSurfaces.turnId, left.id), eq(turnSurfaces.type, 'bank_transaction')));
    expect(stored).toBeDefined();
    expect((stored.payload as { planId?: unknown }).planId ?? null).toBeNull();
  });

  it('is null once the plan is gone, and goes with its story', async () => {
    const story = await seedStory(admin);
    money = null;
    const invite = await play(story);
    const gig = day(10);
    const planId = await plan(story, invite.id, { date: gig.date, title: 'gig with nessa' });
    money = ticket(gig.label);
    await play(story);
    expect((await tab(admin)).activity[0].plan).toMatchObject({ id: planId });

    // The plan deleted (its beat, or its story, going).
    await db.delete(plans).where(eq(plans.id, planId!));
    expect((await tab(admin)).activity[0]).toMatchObject({ kind: 'purchase', plan: null });

    // The story deleted takes the ticket too.
    await db.delete(storylinesTable).where(eq(storylinesTable.id, story.storylineId));
    expect((await tab(admin)).activity).toEqual([]);
  });

  it('is never another player’s plan', async () => {
    env.PHONE_APPS = 'on';
    const mine = await seedStory(admin);
    const theirs = await seedStory(player);
    money = null;
    const theirBeat = await play(theirs);
    const gig = day(10);
    await plan(theirs, theirBeat.id, { date: gig.date, title: 'gig with nessa' });
    money = ticket(gig.label);
    await play(mine);
    expect((await tab(admin)).activity[0].plan).toBeNull();
  });
});

describe('the balance', () => {
  it('never goes below $0: what the reader pays is written smaller, then left out', async () => {
    const story = await seedStory(admin);
    money = { kind: 'purchase', amount: 100 };
    await play(story);
    await play(story);
    // $41.60 left: a $100 purchase is written as $41.60.
    const third = await writeBeat(story, NEW_APP);
    expect(third.surfaces[0]).toMatchObject({ amount: { cents: STARTING_BALANCE_CENTS - 20_000 } });
    expect(lastPrompt().prompt).toContain('Their balance is $41.60.');
    expect(tracked).toContainEqual({
      name: 'tab_transaction_written',
      properties: { kind: 'purchase', fitted: true, acts: 0 },
    });
    await answer(story, third.id, third.choices[2].id, NEW_APP);
    expect((await tab(admin)).balance).toEqual({ cents: 0, label: '$0.00' });

    // At $0 a request can't be written, nor its acts.
    money = { kind: 'request', amount: 18 };
    const fourth = await writeBeat(story, NEW_APP);
    expect(fourth.surfaces).toEqual([]);
    expect(fourth.choices.map((c) => c.act)).toEqual([null, null, null]);
    expect(tracked).toContainEqual({
      name: 'tab_transaction_written',
      properties: { kind: 'request', fitted: true, acts: 0 },
    });
    await answer(story, fourth.id, fourth.choices[0].id, NEW_APP);

    // Money coming in still comes in.
    money = { kind: 'received', amount: 20 };
    await play(story);
    expect((await tab(admin)).balance!.cents).toBe(2000);
  });

  it('pays a request no bigger than the balance', async () => {
    const story = await seedStory(admin);
    money = { kind: 'purchase', amount: 100 };
    await play(story);
    await play(story);
    money = { kind: 'request', amount: 60 };
    const turn = await writeBeat(story, NEW_APP);
    expect(turn.surfaces[0]).toMatchObject({ amount: { cents: STARTING_BALANCE_CENTS - 20_000 } });
    await answer(story, turn.id, turn.choices[0].id, NEW_APP);
    expect((await tab(admin)).balance!.cents).toBe(0);
  });
});

describe('the history', () => {
  it('keeps the player’s whole life across stories', async () => {
    const first = await seedStory(admin, { title: 'Pizza night' });
    const turn = await writeBeat(first, NEW_APP);
    await answer(first, turn.id, turn.choices[0].id, NEW_APP);
    const second = await seedStory(admin, {
      title: 'The wedding',
      nessaPersonId: first.nessa.personId,
    });
    money = { kind: 'received', amount: 20, note: '🚕 cab home' };
    await play(second);

    const { balance, activity } = await tab(admin);
    expect(balance!.cents).toBe(STARTING_BALANCE_CENTS - 1800 + 2000);
    expect(activity.map((a) => [a.storylineId, a.kind, a.status])).toEqual([
      [second.storylineId, 'received', 'paid'],
      [first.storylineId, 'request', 'paid'],
    ]);
  });

  it('leaves out a transaction naming someone not met yet, though its money counts', async () => {
    const story = await seedStory(admin);
    money = { kind: 'sent', amount: 12, note: '🎁 for michael' };
    await play(story);
    const { balance, activity } = await tab(admin);
    expect(activity).toEqual([]);
    expect(balance!.cents).toBe(STARTING_BALANCE_CENTS - 1200);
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
      sideAPartnerCharacterId: mine.nessa.characterId,
      sideBPartnerCharacterId: theirs.nessa.characterId,
      sideAPartnerIndex: 1,
      sideBPartnerIndex: 1,
      sideAName: 'Blossom',
      sideBName: 'Nessa',
    });
    money = { kind: 'received', amount: 50, note: '🎂 their side' };
    await play(theirs);
    money = { kind: 'received', amount: 20, note: '🚕 my side' };
    await play(mine);

    const { balance, activity } = await tab(admin);
    expect(activity.map((a) => a.note)).toEqual(['🚕 my side']);
    expect(balance!.cents).toBe(STARTING_BALANCE_CENTS + 2000);
    expect((await tab(partner)).activity.map((a) => a.note)).toEqual(['🎂 their side']);
  });

  it('has nothing for a guest, who is never written money', async () => {
    env.PHONE_APPS = 'on';
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUESTS.push(guest.id);
    const story = await seedStory(guest.id);
    await writeBeat(story, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate');
    expect(await storedTypes(story.sessionId)).not.toContain('bank_transaction');
    expect(await tab(guest.id)).toEqual({ balance: null, activity: [], truncated: false });
  });

  it('follows the switch: nothing for a player it does not cover', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(player);
    await play(story, 0);
    expect((await tab(player)).activity).toHaveLength(1);
    env.PHONE_APPS = 'admins';
    expect(await tab(player)).toEqual({ balance: null, activity: [], truncated: false });
    env.PHONE_APPS = 'off';
    expect(await tab(admin)).toEqual({ balance: null, activity: [], truncated: false });
  });

  it('forgets a deleted story’s money, and the balance with it', async () => {
    const story = await seedStory(admin);
    await play(story, 0);
    expect((await tab(admin)).balance!.cents).toBe(STARTING_BALANCE_CENTS - 1800);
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
    expect(await deleteStory(admin, template.id)).toBe(true);
    expect(await tab(admin)).toEqual({
      balance: { cents: STARTING_BALANCE_CENTS, label: '$241.60' },
      activity: [],
      truncated: false,
    });
  });
});

describe('deleting the account', () => {
  it('takes every transaction and act with it: they are only ever the turns', async () => {
    const story = await seedStory(admin);
    await play(story, 0);
    const turnIds = (
      await db
        .select({ id: storyTurns.id })
        .from(storyTurns)
        .where(eq(storyTurns.sessionId, story.sessionId))
    ).map((t) => t.id);
    expect(await storedTypes(story.sessionId)).toEqual(['bank_transaction']);

    await purgeUsersByEmail(`${ADMIN}@tab.local`);
    expect(
      await db
        .select({ id: turnSurfaces.id })
        .from(turnSurfaces)
        .where(inArray(turnSurfaces.turnId, turnIds))
    ).toEqual([]);
    expect(
      await db
        .select({ id: turnChoices.id })
        .from(turnChoices)
        .where(inArray(turnChoices.turnId, turnIds))
    ).toEqual([]);
  });
});
