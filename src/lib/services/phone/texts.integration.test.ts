import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

/**
 * The texts app's history across stories (`GET /api/v1/me/phone/texts`,
 * `…/texts/{personId}`), through the real handlers against a real database
 * and the fake model: the DM app's rules (`phone-apps.integration.test.ts`),
 * read from the beats' texts.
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

const { env: realEnv } = await import('@/env');
const env = realEnv as { PHONE_APPS: 'admins' | 'on' | 'off' };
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
const { getGenerator } = await import('@/lib/ai');
const { turnPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { purgeUsersByEmail } = await import('@/lib/services/users/users.writer');
const { deleteStory } = await import('@/lib/services/chatgpt/chatgpt.service');
const { SEED_STORIES } = await import('@/lib/pool/seeds');

const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const textsRoute = await import('@/app/api/v1/me/phone/texts/route');
const threadRoute = await import('@/app/api/v1/me/phone/texts/[personId]/route');

const ADMIN = 'user_texts_admin';
const PLAYER = 'user_texts_player';
const PARTNER = 'user_texts_partner';
const EVERYONE = [ADMIN, PLAYER, PARTNER];
const GUESTS: string[] = [];

const request = (path: string, init: { method?: string; body?: unknown } = {}) =>
  new Request(`http://api.test${path}`, {
    method: init.method ?? 'GET',
    headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

let current = '';
auth.requireCurrentUser.mockImplementation(async () => {
  const user = await userReader.getUserById(current);
  if (!user) throw new Error(`test fixture: no user ${current}`);
  return user;
});
const as = (userId: string) => (current = userId);

type Who = { personId: string; characterId: string };
type Story = { userId: string; storylineId: string; sessionId: string; maya: Who; theo: Who };

/** A story with Maya and Theo met from the first beat, and Michael only much later. */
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
  const theo = await persons.createPerson(userId, { name: 'Theo' });
  const michael = await persons.createPerson(userId, { name: 'Michael' });
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, mayaId);
  const c = await storylines.castCharacter(userId, storyline.id, theo.id);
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
    maya: { personId: mayaId, characterId: b.id },
    theo: { personId: theo.id, characterId: c.id },
  };
}

async function makeUser(clerkId: string, role: 'admin' | 'player') {
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@texts.local`, role })
    .returning({ id: users.id });
  return user.id;
}

/** What the writer writes next: texts newest first, by first name, and a reply to send. */
let next = {
  texts: [
    ['Maya', 'are you up'],
    ['Maya', 'hiii'],
  ] as Array<[string, string]>,
  reply: 'lol yes' as string | null,
};
const fake = getGenerator() as import('@/lib/ai').FakeGenerator;
fake.register(turnPrompt, ({ vars }) => {
  const id = (name: string) => vars.storyline.characters.find((c) => c.name === name)!.id;
  return {
    isEnding: false,
    headline: 'Your phone lights up.',
    surfaceKind: 'imessage_notifications' as const,
    clockTime: '1:47',
    dateLabel: 'Saturday, June 14',
    notifications: next.texts.map(([name, text]) => ({
      senderCharacterId: shortId(id(name)),
      text,
    })),
    narrative: 'You look at it for a long time.',
    replyLater: 'none' as const,
    blockedByCharacterId: null,
    choices: [
      { label: 'Text back', description: null, reply: next.reply },
      { label: 'Leave it', description: null, reply: null },
    ],
  };
});

type TurnBody = { turn: { id: string; choices: Array<{ id: string }> } };

async function writeBeat(story: Story) {
  as(story.userId);
  const response = await turnRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/turn`, { method: 'POST' }),
    ctx({ sessionId: story.sessionId })
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as TurnBody).turn;
}

async function play(story: Story, choice = 0) {
  const turn = await writeBeat(story);
  as(story.userId);
  const response = await answerRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/answer`, {
      method: 'POST',
      body: { turnId: turn.id, choiceId: turn.choices[choice].id },
    }),
    ctx({ sessionId: story.sessionId })
  );
  expect(response.status).toBe(200);
  await drain();
  return turn;
}

type Message = { from: string; text: string; storylineId: string; turnId: string };

async function inbox(userId: string) {
  as(userId);
  const response = await textsRoute.GET(request('/api/v1/me/phone/texts'), ctx({}));
  expect(response.status).toBe(200);
  return (await response.json()) as {
    threads: Array<{
      person: { id: string; name: string; isSelf: boolean };
      lastMessage: Message;
      unread: boolean;
      storyTitle: string;
    }>;
  };
}

async function thread(userId: string, personId: string) {
  as(userId);
  const response = await threadRoute.GET(
    request(`/api/v1/me/phone/texts/${personId}`),
    ctx({ personId })
  );
  return {
    status: response.status,
    body: (await response.json()) as {
      thread: {
        person: { name: string };
        unread: boolean;
        truncated: boolean;
        storyTitle: string;
        messages: Message[];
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
  if (GUESTS.length) await db.delete(users).where(inArray(users.id, GUESTS.splice(0)));
}

let admin: string;
let player: string;

beforeEach(async () => {
  await wipe();
  env.PHONE_APPS = 'admins';
  next = {
    texts: [
      ['Maya', 'are you up'],
      ['Maya', 'hiii'],
    ],
    reply: 'lol yes',
  };
  admin = await makeUser(ADMIN, 'admin');
  player = await makeUser(PLAYER, 'player');
});

afterAll(wipe);

describe('the texts app', () => {
  it('lists each person once, newest first, with the last message, the story and unread', async () => {
    const story = await seedStory(admin);
    await play(story);

    let { threads } = await inbox(admin);
    expect(threads).toEqual([
      {
        person: { id: story.maya.personId, name: 'Maya', isSelf: false },
        lastMessage: expect.objectContaining({ from: 'you', text: 'lol yes' }),
        unread: false,
        storyTitle: 'The spare key',
      },
    ]);

    next = { texts: [['Theo', 'you coming?']], reply: null };
    await writeBeat(story);
    ({ threads } = await inbox(admin));
    expect(threads.map((t) => [t.person.name, t.lastMessage.text, t.unread])).toEqual([
      ['Theo', 'you coming?', true],
      ['Maya', 'lol yes', false],
    ]);

    const { status, body } = await thread(admin, story.maya.personId);
    expect(status).toBe(200);
    expect(body.thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['them', 'hiii'],
      ['them', 'are you up'],
      ['you', 'lol yes'],
    ]);
    expect(body.thread).toMatchObject({
      unread: false,
      truncated: false,
      storyTitle: 'The spare key',
    });
  });

  it('gives the reply to whoever texted last on the beat', async () => {
    const story = await seedStory(admin);
    next = {
      texts: [
        ['Theo', 'theo is newest'],
        ['Maya', 'maya is older'],
      ],
      reply: 'omw',
    };
    await play(story);

    const theo = await thread(admin, story.theo.personId);
    expect(theo.body.thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['them', 'theo is newest'],
      ['you', 'omw'],
    ]);
    const maya = await thread(admin, story.maya.personId);
    expect(maya.body.thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['them', 'maya is older'],
    ]);
  });

  it('runs one person’s thread across stories, a story after another', async () => {
    const first = await seedStory(admin, { title: 'The spare key' });
    await play(first);
    const second = await seedStory(admin, {
      title: 'The wedding',
      mayaPersonId: first.maya.personId,
    });
    next = { texts: [['Maya', 'new story who dis']], reply: 'lmao' };
    await play(second);

    const { threads } = await inbox(admin);
    expect(threads.find((t) => t.person.id === first.maya.personId)?.storyTitle).toBe(
      'The wedding'
    );
    const { body } = await thread(admin, first.maya.personId);
    expect(body.thread.messages.map((m) => [m.storylineId, m.text])).toEqual([
      [first.storylineId, 'hiii'],
      [first.storylineId, 'are you up'],
      [first.storylineId, 'lol yes'],
      [second.storylineId, 'new story who dis'],
      [second.storylineId, 'lmao'],
    ]);
  });

  it('leaves out a text naming someone the player has not met yet', async () => {
    const story = await seedStory(admin);
    next = {
      texts: [
        ['Maya', 'michael asked about you'],
        ['Maya', 'hey'],
      ],
      reply: 'who is michael',
    };
    await play(story);
    const { body } = await thread(admin, story.maya.personId);
    expect(body.thread.messages.map((m) => m.text)).toEqual(['hey']);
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
    next = { texts: [['Maya', 'only on their side']], reply: 'their reply' };
    await play(theirs);
    next = { texts: [['Maya', 'only on my side']], reply: null };
    await play(mine);

    const { threads } = await inbox(admin);
    expect(threads.map((t) => t.person.id)).toEqual([mine.maya.personId]);
    const { body } = await thread(admin, mine.maya.personId);
    expect(JSON.stringify(body)).not.toContain('their');
    expect((await thread(admin, theirs.maya.personId)).status).toBe(404);
  });

  it('has nothing for a guest', async () => {
    env.PHONE_APPS = 'on';
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUESTS.push(guest.id);
    const story = await seedStory(guest.id);
    await play(story);
    expect((await inbox(guest.id)).threads).toEqual([]);
    expect((await thread(guest.id, story.maya.personId)).status).toBe(404);
  });

  it('follows the switch: nothing for a player it does not cover', async () => {
    const story = await seedStory(player);
    await play(story);
    env.PHONE_APPS = 'on';
    expect((await inbox(player)).threads).toHaveLength(1);
    env.PHONE_APPS = 'admins';
    expect((await inbox(player)).threads).toEqual([]);
    expect((await thread(player, story.maya.personId)).status).toBe(404);
    env.PHONE_APPS = 'off';
    expect((await inbox(admin)).threads).toEqual([]);
  });

  it("never shows someone else's thread", async () => {
    const story = await seedStory(admin);
    await play(story);
    const other = await makeUser(PARTNER, 'admin');
    expect((await thread(other, story.maya.personId)).status).toBe(404);
    expect((await inbox(other)).threads).toEqual([]);
  });

  it('forgets a deleted story’s texts: deleting a ChatGPT story removes its content', async () => {
    const story = await seedStory(admin);
    await play(story);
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

  it('goes with the account: the texts are only ever the turns', async () => {
    const story = await seedStory(admin);
    await play(story);
    const turnIds = (
      await db
        .select({ id: storyTurns.id })
        .from(storyTurns)
        .where(eq(storyTurns.sessionId, story.sessionId))
    ).map((t) => t.id);
    await purgeUsersByEmail(`${ADMIN}@texts.local`);
    const left = await db
      .select({ id: turnSurfaces.id })
      .from(turnSurfaces)
      .where(inArray(turnSurfaces.turnId, turnIds));
    expect(left).toEqual([]);
  });
});
