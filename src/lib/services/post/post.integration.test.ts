import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

/**
 * post, the laptop's mail app, through the real handlers against a real
 * database and the fake model: a choice that answers an email carries its
 * reply like a text's, and `GET /api/v1/me/post` is the player's own past
 * emails, built from their beats.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      MORE_SURFACES: 'admins',
      // An email and a boarding pass alone: DMs compose with them elsewhere.
      PHONE_APPS: 'off',
      LIFE_STATE: 'off',
      STANDING_ON_SCREEN: 'off',
      SETTLE_ALONGSIDE: 'off',
      PAUSES_ROLLOUT: 'off',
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
const env = realEnv as { MORE_SURFACES: 'admins' | 'on' | 'off' };
const { db } = await import('@/index');
const {
  duets,
  persons: personsTable,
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
const { getGenerator } = await import('@/lib/ai');
const { turnMoreSurfacesPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const { purgeUsersByEmail } = await import('@/lib/services/users/users.writer');
const { deleteStory } = await import('@/lib/services/chatgpt/chatgpt.service');
const { SEED_STORIES } = await import('@/lib/pool/seeds');

const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const postRoute = await import('@/app/api/v1/me/post/route');

const ADMIN = 'user_post_admin';
const PLAYER = 'user_post_player';
const PARTNER = 'user_post_partner';
const EVERYONE = [ADMIN, PLAYER, PARTNER];
const GUESTS: string[] = [];

/** An iPhone: every build shows the desk's email close-up. */
const APP = 'ios/1.2 (88)';

const request = (path: string, init: { method?: string; body?: unknown } = {}) =>
  new Request(`http://api.test${path}`, {
    method: init.method ?? 'GET',
    headers: {
      'x-bramble-client': APP,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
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
    .values({ clerkId, email: `${clerkId}@post.local`, role })
    .returning({ id: users.id });
  return user.id;
}

const nulls = {
  clockTime: null,
  dateLabel: null,
  notifications: [],
  emailFromCharacterId: null,
  emailFrom: null,
  emailTimeLabel: null,
  emailSubject: null,
  emailBody: null,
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
};

/** What the email writer writes next: an email from Maya (or a place), with a reply to send. */
let mail = {
  sender: 'Maya',
  fromPlace: null as string | null,
  subject: 'about the key',
  body: 'i kept it because i thought you would ask for it back in person.',
  reply: 'keep it. i mean that.' as string | null,
};
const fake = getGenerator() as import('@/lib/ai').FakeGenerator;
fake.register(turnMoreSurfacesPrompt, ({ vars }) => {
  // Someone not in the cast the writer is given (not met yet) is named by their real id.
  const sender = vars.storyline.characters.find((c) => c.name === mail.sender) ?? {
    id: mail.sender,
  };
  return {
    ...nulls,
    isEnding: false,
    headline: mail.fromPlace ? 'An email just landed.' : 'You have an email.',
    surfaceKind: 'email' as const,
    emailFromCharacterId: mail.fromPlace ? null : shortId(sender.id),
    emailFrom: mail.fromPlace,
    emailTimeLabel: '1:31 am',
    emailSubject: mail.subject,
    emailBody: mail.body,
    narrative: 'You read it twice and close the laptop halfway.',
    replyLater: 'none' as const,
    blockedByCharacterId: null,
    choices: [
      { label: 'Write back', description: null, reply: mail.reply },
      { label: 'Leave it until morning', description: null, reply: null },
    ],
  };
});

const lastPrompt = () =>
  fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)!;

type TurnBody = {
  turn: {
    id: string;
    surfaces: Array<{ type: string; from?: string; fromPerson?: unknown }>;
    choices: Array<{ id: string; label: string; reply: string | null }>;
  };
};

async function writeBeat(story: Story): Promise<TurnBody['turn']> {
  as(story.userId);
  const response = await turnRoute.POST(
    request(`/api/v1/sessions/${story.sessionId}/turn`, { method: 'POST' }),
    ctx({ sessionId: story.sessionId })
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as TurnBody).turn;
}

async function answer(story: Story, turn: TurnBody['turn'], choice = 0) {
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
  return response.json();
}

/** Plays one beat and answers it. */
async function play(story: Story, choice = 0) {
  const turn = await writeBeat(story);
  await answer(story, turn, choice);
  return turn;
}

type PostEmail = {
  from: string;
  fromPerson: { id: string; name: string; isSelf: boolean } | null;
  subject: string;
  preview: string;
  timeLabel: string | null;
  storylineId: string;
  turnId: string;
  at: string;
  replied: boolean;
};

async function post(userId: string) {
  as(userId);
  const response = await postRoute.GET(request('/api/v1/me/post'), ctx({}));
  expect(response.status).toBe(200);
  return ((await response.json()) as { emails: PostEmail[] }).emails;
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
  env.MORE_SURFACES = 'admins';
  mail = {
    sender: 'Maya',
    fromPlace: null,
    subject: 'about the key',
    body: 'i kept it because i thought you would ask for it back in person.',
    reply: 'keep it. i mean that.',
  };
  admin = await makeUser(ADMIN, 'admin');
  player = await makeUser(PLAYER, 'player');
});

afterAll(wipe);

describe('answering an email', () => {
  it('is a choice with a reply, stored and sent like a text’s', async () => {
    const story = await seedStory(admin);
    const turn = await writeBeat(story);

    expect(lastPrompt().promptName).toBe('turn.generate.more_surfaces');
    expect(lastPrompt().system).toContain('- Answering an email: on an email beat');
    expect(turn.surfaces).toEqual([expect.objectContaining({ type: 'email', from: 'Maya' })]);
    expect(turn.choices.map((c) => c.reply)).toEqual(['keep it. i mean that.', null]);
    const stored = await db
      .select({ reply: turnChoices.reply })
      .from(turnChoices)
      .where(eq(turnChoices.turnId, turn.id))
      .orderBy(turnChoices.orderIndex);
    expect(stored.map((c) => c.reply)).toEqual(['keep it. i mean that.', null]);

    // And again from the session, as the app reads it on a relaunch.
    as(admin);
    const session = await sessionRoute.GET(
      request(`/api/v1/sessions/${story.sessionId}`),
      ctx({ sessionId: story.sessionId })
    );
    const body = await session.json();
    expect(body.session.turn.choices[0].reply).toBe('keep it. i mean that.');
  });

  it('is trimmed, and a blank one is no reply, as a text’s is', async () => {
    const story = await seedStory(admin);
    mail.reply = '  keep it.  ';
    const turn = await writeBeat(story);
    expect(turn.choices[0].reply).toBe('keep it.');

    const other = await seedStory(admin, { title: 'The wedding' });
    mail.reply = '   ';
    expect((await writeBeat(other)).choices[0].reply).toBeNull();
  });

  it('is remembered as written back, not texted, by the next beat', async () => {
    const story = await seedStory(admin);
    await play(story, 0);
    await writeBeat(story);
    expect(lastPrompt().prompt).toContain('  You wrote back to the email: keep it. i mean that.');
    expect(lastPrompt().prompt).not.toContain('You texted');
  });

  it('marks the email replied in post, and an action leaves it unreplied', async () => {
    const story = await seedStory(admin);
    const first = await play(story, 0);
    mail.subject = 'one more thing';
    const second = await play(story, 1);
    mail.subject = 'still there?';
    const open = await writeBeat(story);

    const emails = await post(admin);
    expect(emails.map((e) => [e.turnId, e.subject, e.replied])).toEqual([
      [open.id, 'still there?', false],
      [second.id, 'one more thing', false],
      [first.id, 'about the key', true],
    ]);
    expect(emails[2]).toEqual({
      from: 'Maya',
      fromPerson: { id: story.maya.personId, name: 'Maya', isSelf: false },
      subject: 'about the key',
      preview: 'i kept it because i thought you would ask for it back in person.',
      timeLabel: '1:31 am',
      storylineId: story.storylineId,
      turnId: first.id,
      at: expect.any(String),
      replied: true,
    });
  });
});

describe("the email on the turn: who it's from", () => {
  const MAYA_VIEW = (story: Story) => ({ id: story.maya.personId, name: 'Maya', isSelf: false });

  it('carries the person for someone in the cast, and null for a place', async () => {
    const story = await seedStory(admin);
    const fromMaya = await play(story);
    expect(fromMaya.surfaces).toEqual([
      expect.objectContaining({ type: 'email', from: 'Maya', fromPerson: MAYA_VIEW(story) }),
    ]);

    mail = { ...mail, fromPlace: 'housing office' };
    const fromPlace = await writeBeat(story);
    expect(fromPlace.surfaces).toEqual([
      expect.objectContaining({ type: 'email', from: 'housing office', fromPerson: null }),
    ]);

    // From the session too: the open beat and the history.
    as(admin);
    const response = await sessionRoute.GET(
      request(`/api/v1/sessions/${story.sessionId}`),
      ctx({ sessionId: story.sessionId })
    );
    const body = await response.json();
    expect(body.session.turn.surfaces[0].fromPerson).toBeNull();
    expect(body.session.history[0].turn.surfaces[0].fromPerson).toEqual(MAYA_VIEW(story));
  });

  it('follows a rename, as a text sender does', async () => {
    const story = await seedStory(admin);
    await writeBeat(story);
    await db
      .update(personsTable)
      .set({ name: 'Maya Chen' })
      .where(eq(personsTable.id, story.maya.personId));
    const again = await writeBeat(story);
    expect(again.surfaces[0]).toMatchObject({
      from: 'Maya Chen',
      fromPerson: { id: story.maya.personId, name: 'Maya Chen' },
    });
  });

  it('is sent in the streamed draft as on the finished beat', async () => {
    const story = await seedStory(admin);
    as(admin);
    const response = await turnRoute.POST(
      new Request(`http://api.test/api/v1/sessions/${story.sessionId}/turn`, {
        method: 'POST',
        headers: { 'x-bramble-client': APP, accept: 'text/event-stream' },
      }),
      ctx({ sessionId: story.sessionId })
    );
    const events = (await response.text())
      .split('\n\n')
      .filter((block) => block.startsWith('event: '))
      .map((block) => {
        const [event, data] = block.split('\n');
        return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
      });
    const drafted = events
      .filter((e) => e.event === 'draft')
      .flatMap((e) => e.data.surfaces as Array<{ type: string; fromPerson: unknown }>)
      .filter((s) => s.type === 'email');
    expect(drafted.length).toBeGreaterThan(0);
    expect(drafted.at(-1)!.fromPerson).toEqual(MAYA_VIEW(story));
    const done = events.find((e) => e.event === 'done')!.data;
    expect(done.turn.surfaces[0].fromPerson).toEqual(MAYA_VIEW(story));
  });

  it('is never someone the reader has not met: such an email is not shown at all', async () => {
    const story = await seedStory(admin);
    mail.sender = story.michael.characterId;
    const turn = await writeBeat(story);
    expect(turn.surfaces).toEqual([]);
    expect(JSON.stringify(turn)).not.toContain('Michael');
  });

  it('is the person on the reader’s own side of a story for two', async () => {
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
    const turn = await writeBeat(mine);
    expect(turn.surfaces[0]).toMatchObject({ fromPerson: MAYA_VIEW(mine) });
    expect(JSON.stringify(turn)).not.toContain(theirs.maya.personId);
  });
});

describe('GET /api/v1/me/post', () => {
  it('lists the player’s emails across their stories, newest first', async () => {
    const first = await seedStory(admin, { title: 'The spare key' });
    await play(first);
    mail = { ...mail, fromPlace: 'housing office', subject: 'your room', reply: null };
    const second = await seedStory(admin, {
      title: 'The wedding',
      mayaPersonId: first.maya.personId,
    });
    await play(second);

    const emails = await post(admin);
    expect(emails.map((e) => [e.storylineId, e.from, e.fromPerson?.name ?? null])).toEqual([
      [second.storylineId, 'housing office', null],
      [first.storylineId, 'Maya', 'Maya'],
    ]);
    expect(Date.parse(emails[0].at)).toBeGreaterThanOrEqual(Date.parse(emails[1].at));
  });

  it('shows only emails, never texts or a boarding pass', async () => {
    const story = await seedStory(admin);
    await play(story);
    await db
      .update(turnSurfaces)
      .set({ type: 'boarding_pass' })
      .where(
        inArray(
          turnSurfaces.turnId,
          db
            .select({ id: storyTurns.id })
            .from(storyTurns)
            .where(eq(storyTurns.sessionId, story.sessionId))
        )
      );
    expect(await post(admin)).toEqual([]);
  });

  it('leaves out an email naming someone the player has not met yet, never its own sender', async () => {
    const story = await seedStory(admin);
    mail.body = 'michael asked about you. i did not tell him.';
    await play(story);
    mail = { ...mail, subject: 'maya again', body: 'it is maya. hi.' };
    const kept = await play(story);
    mail = { ...mail, fromPlace: 'leasing office', subject: 'for michael', body: 'hi.' };
    await play(story);

    expect((await post(admin)).map((e) => e.turnId)).toEqual([kept.id]);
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
    mail.subject = 'only on their side';
    await play(theirs);
    mail.subject = 'only on my side';
    await play(mine);

    expect((await post(admin)).map((e) => e.subject)).toEqual(['only on my side']);
    expect((await post(partner)).map((e) => e.subject)).toEqual(['only on their side']);
  });

  it('has nothing for a guest: the inbox is an account’s', async () => {
    env.MORE_SURFACES = 'on';
    const [guest] = await db
      .insert(users)
      .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 86_400_000) })
      .returning({ id: users.id });
    GUESTS.push(guest.id);
    const story = await seedStory(guest.id);
    await play(story);
    // An email on their beat, whatever the writer chose, and still nothing.
    const [turn] = await db
      .select({ id: storyTurns.id })
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, story.sessionId));
    await db.insert(turnSurfaces).values({
      turnId: turn.id,
      type: 'email',
      version: 1,
      position: 5,
      payload: {
        fromCharacterId: null,
        fromPersonId: null,
        fromName: 'housing office',
        timeLabel: null,
        subject: 'your room',
        body: 'hi.',
      },
    });
    expect(await post(guest.id)).toEqual([]);
  });

  it('follows the switch: admins by default, everyone when on, nobody when off', async () => {
    env.MORE_SURFACES = 'on';
    const story = await seedStory(player);
    await play(story);
    expect(await post(player)).toHaveLength(1);

    env.MORE_SURFACES = 'admins';
    expect(await post(player)).toEqual([]);

    const mine = await seedStory(admin);
    await play(mine);
    expect(await post(admin)).toHaveLength(1);
    env.MORE_SURFACES = 'off';
    expect(await post(admin)).toEqual([]);
    expect(await post(player)).toEqual([]);
  });

  it("never shows someone else's emails", async () => {
    const story = await seedStory(admin);
    await play(story);
    const other = await makeUser(PARTNER, 'admin');
    expect(await post(other)).toEqual([]);
  });

  it('forgets a deleted story’s emails: deleting a ChatGPT story removes its content', async () => {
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
    expect(await post(admin)).toHaveLength(1);

    expect(await deleteStory(admin, template.id)).toBe(true);
    expect(await post(admin)).toEqual([]);
  });
});

describe('deleting the account', () => {
  it('takes every email with it: they are only ever the turns', async () => {
    const story = await seedStory(admin);
    await play(story);
    const turnIds = (
      await db
        .select({ id: storyTurns.id })
        .from(storyTurns)
        .where(eq(storyTurns.sessionId, story.sessionId))
    ).map((t) => t.id);
    expect(await post(admin)).toHaveLength(1);

    await purgeUsersByEmail(`${ADMIN}@post.local`);
    const left = await db
      .select({ id: turnSurfaces.id })
      .from(turnSurfaces)
      .where(inArray(turnSurfaces.turnId, turnIds));
    expect(left).toEqual([]);
  });
});
