import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * An email on the laptop and a boarding pass by the passport (`MORE_SURFACES`),
 * through the real turn route: who may be written one, and what is sent.
 *
 * Two gates and both must hold: the switch covers the player, and the app
 * asking can show them (`clientShowsMoreSurfaces`). The first story never gets
 * them: onboarding plays it on the phone alone.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  // Phone apps off: these tests are about the email and the boarding pass
  // alone (phone-apps.integration.test.ts composes the two).
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake', PHONE_APPS: 'off' } };
});
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
const afterWork = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => {
    afterWork.push(Promise.resolve().then(work));
  },
}));

const { env } = await import('@/env');
const { db } = await import('@/index');
const {
  storylines: storylinesTable,
  storylineSessions,
  users,
} = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const timeline = await import('@/lib/services/timeline/timeline.service');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const { getFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { turnPrompt, turnMoreSurfacesPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');

const CLERK = 'user_more_surfaces';
let userId: string;
let storylineId: string;
let mayaCharacterId: string;

const ctx = (sessionId: string) => ({ params: Promise.resolve({ sessionId }) });

const turnRequest = (sessionId: string, client?: string, stream = false) =>
  new Request(`http://api.test/api/v1/sessions/${sessionId}/turn`, {
    method: 'POST',
    headers: {
      ...(client ? { 'x-bramble-client': client } : {}),
      ...(stream ? { accept: 'text/event-stream' } : {}),
    },
  });

const NEW_IOS = 'ios/1.2 (88)';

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

const shell = {
  isEnding: false,
  narrative: 'You read it twice and close the laptop halfway.',
  replyLater: 'none' as const,
  blockedByCharacterId: null,
  choices: [
    { label: 'Answer it now', description: null, reply: null },
    { label: 'Leave it until morning', description: null, reply: null },
  ],
};

const emailBeat = () => ({
  ...shell,
  ...nulls,
  headline: 'Maya finally wrote back, properly.',
  surfaceKind: 'email' as const,
  emailFromCharacterId: shortId(mayaCharacterId),
  emailTimeLabel: '1:31 am',
  emailSubject: 'about the key',
  emailBody: 'i kept it because i thought you would ask for it back in person.',
});

const tripBeat = () => ({
  ...shell,
  ...nulls,
  headline: 'The flight is booked.',
  surfaceKind: 'boarding_pass' as const,
  tripFromCode: 'jfk',
  tripFromCity: 'new york',
  tripToCode: 'LIS',
  tripToCity: 'lisbon',
  tripDateLabel: 'FRI 10/03',
  tripBoardsLabel: '9:40 PM',
  tripGate: 'B12',
  tripSeat: '14A',
  tripFlight: 'BR 214',
  tripWhenLabel: 'six days from now',
});

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
  const [user] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'owner@more-surfaces.local', role: 'admin' })
    .returning({ id: users.id });
  userId = user.id;
  auth.requireCurrentUser.mockImplementation(async () => {
    const found = await userReader.getUserByClerkId(CLERK);
    if (!found) throw new Error('test fixture: no user');
    return found;
  });

  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
  });
  storylineId = storyline.id;
  await storylines.markStatus(userId, storylineId, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const a = await storylines.castCharacter(userId, storylineId, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storylineId, maya.id);
  mayaCharacterId = b.id;
  await storylines.relateCharacters(userId, storylineId, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'Maya still has the spare key.',
    participantCharacterIds: [a.id, b.id],
  });
});

afterAll(async () => {
  await Promise.allSettled(afterWork.splice(0));
  await db.delete(users).where(eq(users.clerkId, CLERK));
});

beforeEach(async () => {
  await Promise.allSettled(afterWork.splice(0));
  env.MORE_SURFACES = 'admins';
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, userId));
  await db
    .update(storylinesTable)
    .set({ openingId: null })
    .where(eq(storylinesTable.id, storylineId));
  await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
  const fake = getFakeGenerator();
  fake.reset();
  registerFixtures(fake);
  fake.register(turnMoreSurfacesPrompt, emailBeat);
});

async function playOne(client?: string) {
  const session = await sessions.startSession(userId, storylineId);
  const response = await turnRoute.POST(turnRequest(session.id, client), ctx(session.id));
  expect(response.status).toBe(200);
  const body = await response.json();
  return { session, turn: body.turn, call: getFakeGenerator().foregroundCalls.at(-1)! };
}

describe('who may be written an email or a boarding pass', () => {
  it('a covered player on an iPhone is, and is sent it in the shape the app reads', async () => {
    const { turn, call } = await playOne(NEW_IOS);

    expect(call.promptName).toBe('turn.generate.more_surfaces');
    expect(call.system).toContain('set surfaceKind to email');
    expect(call.system).not.toContain('Most beats are not texts');
    // `EmailMessage` on the iPhone: from, timeLabel, subject, body; and
    // fromPerson, which older apps ignore.
    expect(turn.surfaces).toStrictEqual([
      {
        type: 'email',
        from: 'Maya',
        fromPerson: { id: expect.any(String), name: 'Maya', isSelf: false },
        timeLabel: '1:31 am',
        subject: 'about the key',
        body: 'i kept it because i thought you would ask for it back in person.',
      },
    ]);
  });

  it('a boarding pass is sent in the shape the app reads, airport codes in capitals', async () => {
    getFakeGenerator().register(turnMoreSurfacesPrompt, tripBeat);
    const { turn } = await playOne(NEW_IOS);

    // `BoardingPass` on the iPhone.
    expect(turn.surfaces).toStrictEqual([
      {
        type: 'boarding_pass',
        fromCode: 'JFK',
        fromCity: 'new york',
        toCode: 'LIS',
        toCity: 'lisbon',
        dateLabel: 'FRI 10/03',
        boardsLabel: '9:40 PM',
        gate: 'B12',
        seat: '14A',
        flight: 'BR 214',
        whenLabel: 'six days from now',
      },
    ]);
  });

  it('a resumed session serves the same surface', async () => {
    const { session, turn } = await playOne(NEW_IOS);
    const read = await (
      await sessionRoute.GET(
        new Request(`http://api.test/api/v1/sessions/${session.id}`),
        ctx(session.id)
      )
    ).json();
    expect(read.session.turn.surfaces).toStrictEqual(turn.surfaces);
  });

  // Below the first build that shows them, or anything that doesn't say it
  // can, the writer never sees either kind.
  it.each([
    ['an iPhone build older than the gate', 'ios/0.1 (0)'],
    ['a request that does not say what it is', undefined],
    ['the web or curl', 'curl/8.4.0'],
  ])('%s is not', async (_label, client) => {
    const { turn, call } = await playOne(client);

    expect(call.promptName).toBe('turn.generate');
    expect(call.system).toContain('Most beats are not texts');
    expect(call.system).not.toContain('boarding_pass');
    expect(turn.surfaces.every((s: { type: string }) => s.type === 'imessage_notifications')).toBe(
      true
    );
  });

  it('the Mac never is: it is refused before anything is written', async () => {
    const session = await sessions.startSession(userId, storylineId);
    const before = getFakeGenerator().foregroundCalls.length;

    const response = await turnRoute.POST(
      turnRequest(session.id, 'macos/1.0 (11)'),
      ctx(session.id)
    );

    expect(response.status).toBe(426);
    expect(getFakeGenerator().foregroundCalls.length).toBe(before);
  });

  it('a player the switch does not cover is not', async () => {
    await db.update(users).set({ role: 'player' }).where(eq(users.id, userId));
    const { call } = await playOne(NEW_IOS);
    expect(call.promptName).toBe('turn.generate');

    env.MORE_SURFACES = 'on';
    const { call: on } = await playOne(NEW_IOS);
    expect(on.promptName).toBe('turn.generate.more_surfaces');
  });

  it('the first story is not: onboarding plays it on the phone alone', async () => {
    await db
      .update(storylinesTable)
      .set({ openingId: 'ARE_YOU_UP' })
      .where(eq(storylinesTable.id, storylineId));
    const { call } = await playOne(NEW_IOS);
    expect(call.promptName).toBe('turn.generate');
  });

  /** Off is the kill switch: today's writer, word for word. */
  it('with the switch off nobody is, and the writer is exactly the usual one', async () => {
    env.MORE_SURFACES = 'off';
    const { call } = await playOne(NEW_IOS);

    expect(call.promptName).toBe('turn.generate');
    const usual = turnPrompt.render(call.vars as Parameters<typeof turnPrompt.render>[0]);
    expect(call.system).toBe(usual.system);
    expect(call.prompt).toBe(usual.prompt);
    expect(call.system).toContain(
      '  notifications empty. Most beats are not texts: do not reach for a phone to'
    );
  });
});

describe('a streamed email', () => {
  async function streamedEvents(response: Response) {
    return (await response.text())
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

  it('says what the beat is, never shows half of it, then sends it whole', async () => {
    const session = await sessions.startSession(userId, storylineId);
    const response = await turnRoute.POST(turnRequest(session.id, NEW_IOS, true), ctx(session.id));
    const sent = await streamedEvents(response);
    const drafts = sent.filter((e) => e.event === 'draft').map((e) => e.data);
    const done = sent.at(-1)!;

    expect(done.event).toBe('done');
    const email = done.data.turn.surfaces[0];
    expect(email.type).toBe('email');
    expect(drafts.some((d) => d.kind === 'email')).toBe(true);
    // Every draft's surfaces are none, or the finished email exactly.
    for (const draft of drafts) {
      if (draft.surfaces.length) expect(draft.surfaces).toStrictEqual([email]);
    }
    // And it is drafted before the narrative is.
    const firstWithEmail = drafts.findIndex((d) => d.surfaces.length > 0);
    const firstWithNarrative = drafts.findIndex((d) => d.narrative !== null);
    expect(firstWithEmail).toBeGreaterThanOrEqual(0);
    expect(firstWithEmail).toBeLessThanOrEqual(firstWithNarrative);
  });

  it('a boarding pass likewise, whole or not at all', async () => {
    getFakeGenerator().register(turnMoreSurfacesPrompt, tripBeat);
    const session = await sessions.startSession(userId, storylineId);
    const response = await turnRoute.POST(turnRequest(session.id, NEW_IOS, true), ctx(session.id));
    const sent = await streamedEvents(response);
    const drafts = sent.filter((e) => e.event === 'draft').map((e) => e.data);
    const pass = sent.at(-1)!.data.turn.surfaces[0];

    expect(pass.type).toBe('boarding_pass');
    expect(drafts.some((d) => d.kind === 'boarding_pass')).toBe(true);
    for (const draft of drafts) {
      if (draft.surfaces.length) expect(draft.surfaces).toStrictEqual([pass]);
    }
  });
});
