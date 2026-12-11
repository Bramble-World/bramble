import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

/**
 * Phone apps, phase 1 (DMs), through the real handlers against a real database
 * and the fake model: who the beat writer offers DMs to, what an older app is
 * sent, the streamed drafts, and the DM app's history.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      PHONE_APPS: 'admins',
      // Off so nothing here waits on, or is changed by, life state.
      LIFE_STATE: 'off',
      STANDING_ON_SCREEN: 'off',
      SETTLE_ALONGSIDE: 'off',
      PAUSES_ROLLOUT: 'off',
      // DMs alone, unless a test composes them with an email and a boarding pass.
      MORE_SURFACES: 'off',
    },
  };
});
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
/** `after()` runs at once and is kept, so a test can wait for what it settles. */
const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));

const { env: realEnv } = await import('@/env');
/** The mocked env, which the switch is read from on every call. */
const env = realEnv as {
  PHONE_APPS: 'admins' | 'on' | 'off';
  MORE_SURFACES: 'admins' | 'on' | 'off';
};
const { db } = await import('@/index');
const {
  duets,
  storyTemplates,
  storylines: storylinesTable,
  storyTurns,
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
const { MAX_THREAD_MESSAGES } = await import('./dms.service');

const meRoute = await import('@/app/api/me/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const dmsRoute = await import('@/app/api/v1/me/phone/dms/route');
const threadRoute = await import('@/app/api/v1/me/phone/dms/[personId]/route');

const ADMIN = 'user_phone_admin';
const PLAYER = 'user_phone_player';
const PARTNER = 'user_phone_partner';
const EVERYONE = [ADMIN, PLAYER, PARTNER];
const GUEST_EMAILLESS: string[] = [];

/** The build that ships the phone, and the newest one before it. */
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
  maya: { personId: string; characterId: string };
  michael: { personId: string; characterId: string };
};

/** A story with Maya met from the first beat, and Michael only much later. */
async function seedStory(
  userId: string,
  over: { title?: string; mayaPersonId?: string } = {}
): Promise<Story> {
  const storyline = await storylines.createStoryline(userId, {
    title: over.title ?? 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const mayaId = over.mayaPersonId ?? (await persons.createPerson(userId, { name: 'Maya' })).id;
  const michael = await persons.createPerson(userId, { name: 'Michael' });
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, mayaId);
  const d = await storylines.castCharacter(userId, storyline.id, michael.id);
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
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
    maya: { personId: mayaId, characterId: b.id },
    michael: { personId: michael.id, characterId: d.id },
  };
}

async function makeUser(clerkId: string, role: 'admin' | 'player') {
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@phone.local`, role })
    .returning({ id: users.id });
  return user.id;
}

/** What the phone-apps writer writes next: Maya's DMs, newest first, and a reply to send. */
let dm = { texts: ['saw your story', 'hiii'], reply: 'lol thanks' as string | null };
const fake = getGenerator() as import('@/lib/ai').FakeGenerator;
fake.register(turnPhoneAppsPrompt, ({ vars }) => {
  const maya = vars.storyline.characters.find((c) => c.name === 'Maya')!;
  return {
    isEnding: false,
    headline: 'Maya slid into your DMs.',
    surfaceKind: 'dm_messages' as const,
    clockTime: '1:47',
    dateLabel: 'Saturday, June 14',
    notifications: dm.texts.map((text) => ({ senderCharacterId: shortId(maya.id), text })),
    // tab's fields, which the phone-apps writer always has (tab.integration.test.ts).
    bankKind: null,
    bankCharacterId: null,
    bankMerchant: null,
    bankAmount: null,
    bankNote: null,
    bankWhat: null,
    bankWhen: null,
    // soon's, likewise.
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
    narrative: 'You look at it for a long time.',
    replyLater: 'none' as const,
    blockedByCharacterId: null,
    choices: [
      { label: 'DM her back', description: null, reply: dm.reply, act: 'none' as const },
      { label: 'Leave it on read', description: null, reply: null, act: 'none' as const },
    ],
  };
});

const lastPrompt = () =>
  fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)!;

type TurnBody = {
  turn: {
    id: string;
    surfaces: Array<{ type: string }>;
    choices: Array<{ id: string; act: unknown }>;
  };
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

async function answer(story: Story, turn: TurnBody['turn'], choice = 0, app?: string) {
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
  return response.json();
}

/** Plays one beat and answers it. */
async function play(story: Story, app?: string, choice = 0) {
  const turn = await writeBeat(story, app);
  await answer(story, turn, choice, app);
  return turn;
}

async function storedTypes(sessionId: string) {
  const rows = await db
    .select({ type: turnSurfaces.type })
    .from(turnSurfaces)
    .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
    .where(eq(storyTurns.sessionId, sessionId));
  return rows.map((r) => r.type);
}

async function inbox(userId: string) {
  as(userId);
  const response = await dmsRoute.GET(request('/api/v1/me/phone/dms'), ctx({}));
  expect(response.status).toBe(200);
  return (await response.json()) as {
    threads: Array<{
      person: { id: string; name: string };
      lastMessage: { from: string; text: string; storylineId: string };
      unread: boolean;
    }>;
  };
}

async function thread(userId: string, personId: string) {
  as(userId);
  const response = await threadRoute.GET(
    request(`/api/v1/me/phone/dms/${personId}`),
    ctx({ personId })
  );
  return {
    status: response.status,
    body: (await response.json()) as {
      thread: {
        person: { name: string };
        unread: boolean;
        truncated: boolean;
        messages: Array<{ from: string; text: string; storylineId: string; turnId: string }>;
      };
    },
  };
}

async function drain() {
  await Promise.allSettled(afterWork.splice(0));
}

async function wipe() {
  await drain();
  await db.delete(users).where(inArray(users.clerkId, EVERYONE));
  if (GUEST_EMAILLESS.length) {
    await db.delete(users).where(inArray(users.id, GUEST_EMAILLESS.splice(0)));
  }
}

let admin: string;
let player: string;

beforeEach(async () => {
  await wipe();
  fake.calls.length = 0;
  env.PHONE_APPS = 'admins';
  dm = { texts: ['saw your story', 'hiii'], reply: 'lol thanks' };
  admin = await makeUser(ADMIN, 'admin');
  player = await makeUser(PLAYER, 'player');
});

afterAll(wipe);

describe('who the beat writer offers DMs to', () => {
  it('offers them to a player the switch covers, on an app that can show them', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story, NEW_APP);

    expect(lastPrompt().promptName).toBe('turn.generate.phone_apps');
    expect(lastPrompt().prompt).toContain("Besides texts, the reader's phone has DMs");
    expect(turn.surfaces).toEqual([
      expect.objectContaining({
        type: 'dm_messages',
        sender: expect.objectContaining({ id: story.maya.personId, name: 'Maya' }),
        messages: [{ text: 'saw your story' }, { text: 'hiii' }],
      }),
    ]);
    // A DM reply is a reply, like a text's; nothing acts in an app yet.
    expect(turn.choices.map((c) => [(c as { reply?: string }).reply, c.act])).toEqual([
      ['lol thanks', null],
      [null, null],
    ]);
    expect(await storedTypes(story.sessionId)).toEqual(['dm_messages']);
  });

  it('never offers them to an older app, or one that does not say, whatever the switch', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(admin);
    for (const app of [OLD_APP, undefined, 'web/1.0 (49)']) {
      const turn = await writeBeat(story, app);
      expect(lastPrompt().promptName).toBe('turn.generate');
      expect(lastPrompt().prompt).not.toContain('dm_messages');
      expect(JSON.stringify(turn)).not.toContain('dm_messages');
      await answer(story, turn, 1, app);
    }
    expect(await storedTypes(story.sessionId)).not.toContain('dm_messages');
  });

  it('follows the switch: admins only by default, everyone when on, nobody when off', async () => {
    const theirs = await seedStory(player);
    await play(theirs, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate');

    env.PHONE_APPS = 'on';
    await play(theirs, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate.phone_apps');

    env.PHONE_APPS = 'off';
    const mine = await seedStory(admin);
    await writeBeat(mine, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate');
    expect(lastPrompt().prompt).not.toContain('## DMs');
  });

  it('composes with an email and a boarding pass, in any story', async () => {
    env.MORE_SURFACES = 'admins';
    try {
      const story = await seedStory(admin);
      await writeBeat(story, NEW_APP);
      expect(lastPrompt().promptName).toBe('turn.generate.more_surfaces.phone_apps');
      expect(lastPrompt().system).toContain('set surfaceKind to email');
      expect(lastPrompt().prompt).toContain('## DMs');
    } finally {
      env.MORE_SURFACES = 'off';
    }
  });

  it('is never asked for by a caller that does not say the app can show them', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(admin);
    // The reply sweep, the next story's first beat and onboarding write like this.
    await generateTurn(admin, story.sessionId, { generator: fake });
    expect(lastPrompt().promptName).toBe('turn.generate');
  });
});

describe('an older app on a story with DMs', () => {
  it('is sent them as texts, from the session, an answer and a resumed beat', async () => {
    const story = await seedStory(admin);
    const first = await writeBeat(story, NEW_APP);
    await answer(story, first, 0, NEW_APP);
    const open = await writeBeat(story, NEW_APP);
    expect(open.surfaces[0].type).toBe('dm_messages');

    // The same reader opens the story on an older app.
    as(admin);
    const session = await sessionRoute.GET(
      request(`/api/v1/sessions/${story.sessionId}`, { app: OLD_APP }),
      ctx({ sessionId: story.sessionId })
    );
    const body = await session.json();
    expect(JSON.stringify(body)).not.toContain('dm_messages');
    expect(body.session.turn.surfaces).toEqual([
      expect.objectContaining({
        type: 'imessage_notifications',
        notifications: [
          { sender: expect.objectContaining({ name: 'Maya' }), text: 'saw your story' },
          { sender: expect.objectContaining({ name: 'Maya' }), text: 'hiii' },
        ],
      }),
    ]);
    expect(body.session.history[0].turn.surfaces[0].type).toBe('imessage_notifications');

    const resumed = await writeBeat(story, OLD_APP);
    expect(resumed.id).toBe(open.id);
    expect(resumed.surfaces[0].type).toBe('imessage_notifications');
    const answered = await answer(story, open, 1, OLD_APP);
    expect(JSON.stringify(answered)).not.toContain('dm_messages');

    // And the new app still sees DMs.
    const fresh = await sessionRoute.GET(
      request(`/api/v1/sessions/${story.sessionId}`, { app: NEW_APP }),
      ctx({ sessionId: story.sessionId })
    );
    expect(JSON.stringify(await fresh.json())).toContain('dm_messages');
  });
});

describe('streamed drafts', () => {
  async function stream(story: Story, app: string) {
    as(story.userId);
    const response = await turnRoute.POST(
      request(`/api/v1/sessions/${story.sessionId}/turn`, { method: 'POST', app, stream: true }),
      ctx({ sessionId: story.sessionId })
    );
    const text = await response.text();
    return text
      .split('\n\n')
      .filter((block) => block.startsWith('event: '))
      .map((block) => {
        const [event, data] = block.split('\n');
        return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
      });
  }

  it('says a beat is DMs and sends each message as it is written', async () => {
    const story = await seedStory(admin);
    const events = await stream(story, NEW_APP);
    const drafts = events.filter((e) => e.event === 'draft').map((e) => e.data);

    expect(drafts.some((d) => d.kind === 'dm_messages')).toBe(true);
    const messages = drafts.map((d) =>
      d.surfaces.flatMap((s: { messages?: { text: string }[] }) => s.messages ?? [])
    );
    expect(messages.map((m: unknown[]) => m.length)).toContain(1);
    expect(messages.at(-1)).toEqual([{ text: 'saw your story' }, { text: 'hiii' }]);
    const done = events.find((e) => e.event === 'done')!.data;
    expect(done.turn.surfaces[0].type).toBe('dm_messages');
  });

  it('never streams a DM to an older app', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(admin);
    const events = await stream(story, OLD_APP);
    expect(events.some((e) => e.event === 'done')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('dm_messages');
  });
});

describe('the DM app', () => {
  it('lists each person once, newest first, with the last message and whether it is unread', async () => {
    const story = await seedStory(admin);
    await play(story, NEW_APP);

    let { threads } = await inbox(admin);
    expect(threads).toEqual([
      {
        person: { id: story.maya.personId, name: 'Maya', isSelf: false },
        lastMessage: expect.objectContaining({ from: 'you', text: 'lol thanks' }),
        unread: false,
      },
    ]);

    dm = { texts: ['also', 'wait'], reply: null };
    await writeBeat(story, NEW_APP);
    ({ threads } = await inbox(admin));
    expect(threads[0]).toMatchObject({
      lastMessage: { from: 'them', text: 'also' },
      unread: true,
    });

    const { status, body } = await thread(admin, story.maya.personId);
    expect(status).toBe(200);
    expect(body.thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['them', 'hiii'],
      ['them', 'saw your story'],
      ['you', 'lol thanks'],
      ['them', 'wait'],
      ['them', 'also'],
    ]);
    expect(body.thread).toMatchObject({ unread: true, truncated: false });
    expect(MAX_THREAD_MESSAGES).toBe(200);
  });

  it('runs one person’s thread across stories', async () => {
    const first = await seedStory(admin, { title: 'The spare key' });
    await play(first, NEW_APP);
    const second = await seedStory(admin, {
      title: 'The wedding',
      mayaPersonId: first.maya.personId,
    });
    dm = { texts: ['new story who dis'], reply: 'lmao' };
    await play(second, NEW_APP);

    const { threads } = await inbox(admin);
    expect(threads).toHaveLength(1);
    const { body } = await thread(admin, first.maya.personId);
    expect(body.thread.messages.map((m) => [m.storylineId, m.text])).toEqual([
      [first.storylineId, 'hiii'],
      [first.storylineId, 'saw your story'],
      [first.storylineId, 'lol thanks'],
      [second.storylineId, 'new story who dis'],
      [second.storylineId, 'lmao'],
    ]);
  });

  it('leaves out a message naming someone the player has not met yet', async () => {
    const story = await seedStory(admin);
    dm = { texts: ['michael asked about you', 'hey'], reply: 'who is michael' };
    await play(story, NEW_APP);

    const { body } = await thread(admin, story.maya.personId);
    expect(body.thread.messages.map((m) => m.text)).toEqual(['hey']);
    // Nobody the player hasn't met has a thread, or can be asked for one.
    expect((await thread(admin, story.michael.personId)).status).toBe(404);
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
    dm = { texts: ['only on their side'], reply: 'their reply' };
    await play(theirs, NEW_APP);
    dm = { texts: ['only on my side'], reply: null };
    await play(mine, NEW_APP);

    const { threads } = await inbox(admin);
    expect(threads.map((t) => t.person.id)).toEqual([mine.maya.personId]);
    const { body } = await thread(admin, mine.maya.personId);
    expect(JSON.stringify(body)).not.toContain('their');
    expect((await thread(admin, theirs.maya.personId)).status).toBe(404);
  });

  it('has nothing for a guest, who is never written a DM', async () => {
    env.PHONE_APPS = 'on';
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUEST_EMAILLESS.push(guest.id);
    const story = await seedStory(guest.id);
    // Through the route, from the new app, with the switch on for everyone.
    await writeBeat(story, NEW_APP);
    expect(lastPrompt().promptName).toBe('turn.generate');
    expect(await storedTypes(story.sessionId)).not.toContain('dm_messages');
    await generateTurn(guest.id, story.sessionId, { generator: fake, phoneApps: true });
    expect(lastPrompt().promptName).toBe('turn.generate');

    expect((await inbox(guest.id)).threads).toEqual([]);
    expect((await thread(guest.id, story.maya.personId)).status).toBe(404);
  });

  it('follows the switch: nothing for a player it does not cover', async () => {
    env.PHONE_APPS = 'on';
    const story = await seedStory(player);
    await play(story, NEW_APP);
    expect((await inbox(player)).threads).toHaveLength(1);

    env.PHONE_APPS = 'admins';
    expect((await inbox(player)).threads).toEqual([]);
    expect((await thread(player, story.maya.personId)).status).toBe(404);
    env.PHONE_APPS = 'off';
    expect((await inbox(player)).threads).toEqual([]);
  });

  it("never shows someone else's thread", async () => {
    const story = await seedStory(admin);
    await play(story, NEW_APP);
    const other = await makeUser(PARTNER, 'admin');
    expect((await thread(other, story.maya.personId)).status).toBe(404);
    expect((await inbox(other)).threads).toEqual([]);
  });

  it('forgets a deleted story’s DMs: deleting a ChatGPT story removes its content', async () => {
    const story = await seedStory(admin);
    await play(story, NEW_APP);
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
    expect((await inbox(admin)).threads).toHaveLength(1);

    expect(await deleteStory(admin, template.id)).toBe(true);
    expect((await inbox(admin)).threads).toEqual([]);
    expect((await thread(admin, story.maya.personId)).status).toBe(404);
  });
});

describe('deleting the account', () => {
  it('takes every DM with it: they are only ever the turns', async () => {
    const story = await seedStory(admin);
    await play(story, NEW_APP);
    const turnIds = (
      await db
        .select({ id: storyTurns.id })
        .from(storyTurns)
        .where(eq(storyTurns.sessionId, story.sessionId))
    ).map((t) => t.id);
    expect(await storedTypes(story.sessionId)).toEqual(['dm_messages']);

    await purgeUsersByEmail(`${ADMIN}@phone.local`);
    const left = await db
      .select({ id: turnSurfaces.id })
      .from(turnSurfaces)
      .where(inArray(turnSurfaces.turnId, turnIds));
    expect(left).toEqual([]);
  });
});

describe('GET /api/me phoneApps', () => {
  async function phoneApps(userId: string, app?: string) {
    as(userId);
    const response = await meRoute.GET(request('/api/me', { app }));
    expect(response.status).toBe(200);
    return ((await response.json()) as { phoneApps: boolean }).phoneApps;
  }

  it('is true only when the switch covers the reader and their app can show the phone', async () => {
    expect(await phoneApps(admin, NEW_APP)).toBe(true);
    expect(await phoneApps(admin, OLD_APP)).toBe(false);
    expect(await phoneApps(admin)).toBe(false);
    expect(await phoneApps(player, NEW_APP)).toBe(false);

    env.PHONE_APPS = 'on';
    expect(await phoneApps(player, NEW_APP)).toBe(true);
    expect(await phoneApps(player, OLD_APP)).toBe(false);

    env.PHONE_APPS = 'off';
    expect(await phoneApps(admin, NEW_APP)).toBe(false);
  });

  it('is false for a guest', async () => {
    env.PHONE_APPS = 'on';
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUEST_EMAILLESS.push(guest.id);
    expect(await phoneApps(guest.id, NEW_APP)).toBe(false);
  });
});
