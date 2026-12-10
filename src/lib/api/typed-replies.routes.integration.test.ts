import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';

/**
 * Typed replies through the real answer route (`POST .../answer` with
 * `text`): who may type (`TurnView.typable`), what is refused and how, what
 * is written when it passes, and above all what is never kept, logged or
 * sent when it doesn't. Moderation is the fake reply check, whose markers
 * (`[[reply:care]]`…) pick its verdict under test.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake' } };
});
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
// An ended session's read writes its ending after the response: not here.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: () => {},
}));
// What would be reported to Sentry: none of it may carry the words.
vi.mock('@sentry/nextjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nextjs')>()),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));
const captured = vi.hoisted(
  () =>
    [] as Array<{ userId: string; event: { name: string; properties: Record<string, unknown> } }>
);
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return {
    ...actual,
    track: async (userId: string, event: never) => {
      captured.push({ userId, event });
    },
  };
});

const { db } = await import('@/index');
const t = await import('@/db/schema/tables');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const userReader = await import('@/lib/services/users/users.reader');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const writer = await import('@/lib/services/sessions/sessions.writer');
const { createGuest } = await import('@/lib/services/guests/guests.service');
const { redis } = await import('@/lib/redis/client');
const { REPLY_CHECK_MARKERS } = await import('@/lib/onboarding/safety');
const { REPLY_FLAG_LIMIT } = await import('@/lib/services/sessions/reply-flags');
const { TYPED_REPLY_LABEL } = await import('@/lib/services/sessions/typed-reply');
const { ALLOWED_PROPERTY_KEYS } = await import('@/lib/analytics/events');
const { ConflictError, ReplyNotTypableError } = await import('@/lib/utils/errors');
const answerRoute = await import('@/app/api/v1/sessions/[sessionId]/answer/route');
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const turnRoute = await import('@/app/api/v1/sessions/[sessionId]/turn/route');
const nextRoute = await import('@/app/api/v1/sessions/[sessionId]/next/route');
const startRoute = await import('@/app/api/v1/storylines/[storylineId]/sessions/route');
const Sentry = vi.mocked(await import('@sentry/nextjs'));
const { replyFlagKey } = await import('@/lib/services/sessions/reply-flags');

const CLERK = 'user_typed_replies_route';
/** Only ever in what's typed: found anywhere else, it leaked. */
const SENTINEL = 'quokkasentinel';
const NEW_IOS = 'ios/1.3 (58)';
const OLD_IOS = 'ios/1.3 (57)';

type Who = { id: string; selfId: string; mayaId: string; storylineId: string };
let account: Who;
let guest: Who;
/** Who the route sees as signed in. */
let signedIn: string;

/** Every console line written while the file runs: none may carry the words. */
const logged: string[] = [];

async function cast(userId: string): Promise<Who> {
  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const character = await storylines.castCharacter(userId, storyline.id, maya.id);
  return { id: userId, selfId: self.id, mayaId: character.id, storylineId: storyline.id };
}

beforeAll(async () => {
  await db.delete(t.users).where(eq(t.users.clerkId, CLERK));
  const [user] = await db
    .insert(t.users)
    .values({ clerkId: CLERK, email: 'owner@typed-replies.local' })
    .returning({ id: t.users.id });
  account = await cast(user.id);
  const made = await createGuest(null);
  guest = await cast(made.user.id);

  auth.requireCurrentUser.mockImplementation(async () => {
    const found = await userReader.getUserById(signedIn);
    if (!found) throw new Error('test fixture: no user');
    return found;
  });

  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    const original = console[level];
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      void original;
    });
  }
});

afterAll(async () => {
  await db.delete(t.users).where(eq(t.users.id, account.id));
  await db.delete(t.users).where(eq(t.users.id, guest.id));
  await redis('test').del(`replyflags:${account.id}`);
  vi.restoreAllMocks();
});

beforeEach(async () => {
  signedIn = account.id;
  captured.length = 0;
  await redis('test').del(`replyflags:${account.id}`);
});

afterEach(() => {
  // Nowhere in any log line, whatever the test did.
  expect(logged.filter((line) => line.includes(SENTINEL))).toEqual([]);
});

/** A fresh playthrough with one open beat, texts unless told otherwise. */
async function openBeat(
  who: Who,
  over: Partial<Parameters<typeof sessions.openTurn>[2]> = {}
): Promise<{ sessionId: string; turnId: string; choiceId: string }> {
  const session = await sessions.startSession(who.id, who.storylineId);
  // The sender is Maya: her person id, not the reader's.
  const [mayaPerson] = await db
    .select({ personId: t.characters.personId })
    .from(t.characters)
    .where(eq(t.characters.id, who.mayaId));
  const turn = await sessions.openTurn(who.id, session.id, {
    headline: 'Maya texted at 1:47.',
    narrativeContent: 'You read it twice.',
    choices: [{ label: 'Text back', reply: 'hey, still up' }, { label: 'Put the phone down' }],
    surfaces: [
      {
        type: 'imessage_notifications',
        version: 1,
        payload: {
          clockTime: '1:47',
          dateLabel: null,
          notifications: [
            { characterId: who.mayaId, personId: mayaPerson.personId, text: 'you up?' },
          ],
        },
      },
    ],
    ...over,
  });
  return { sessionId: session.id, turnId: turn.id, choiceId: turn.choices[0]?.id ?? '' };
}

const dmSurface = async (who: Who) => {
  const [mayaPerson] = await db
    .select({ personId: t.characters.personId })
    .from(t.characters)
    .where(eq(t.characters.id, who.mayaId));
  return {
    type: 'dm_messages',
    version: 1,
    payload: {
      characterId: who.mayaId,
      personId: mayaPerson.personId,
      clockTime: '1:47',
      dateLabel: null,
      messages: [{ text: 'saw your story' }],
    },
  };
};

/** What the answer route sends back, as far as these tests read it. */
type AnswerBody = {
  error: {
    code: string;
    fields?: Record<string, string>;
    flag?: string;
    retryAfter?: number;
  };
  turn: { typable: unknown; choices: Array<{ id: string; [key: string]: unknown }> };
};

const ctx = (sessionId: string) => ({ params: Promise.resolve({ sessionId }) });

async function answer(
  sessionId: string,
  body: Record<string, unknown>,
  client: string | null = NEW_IOS
): Promise<{ status: number; body: AnswerBody; headers: Headers }> {
  const response = await answerRoute.POST(
    new Request(`http://api.test/api/v1/sessions/${sessionId}/answer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(client ? { 'x-bramble-client': client } : {}),
      },
      body: JSON.stringify(body),
    }),
    ctx(sessionId)
  );
  return { status: response.status, body: await response.json(), headers: response.headers };
}

async function typable(sessionId: string, client: string | null = NEW_IOS) {
  const response = await sessionRoute.GET(
    new Request(`http://api.test/api/v1/sessions/${sessionId}`, {
      headers: client ? { 'x-bramble-client': client } : {},
    }),
    ctx(sessionId)
  );
  expect(response.status).toBe(200);
  const { session } = await response.json();
  return session.turn?.typable ?? null;
}

/** The typed rows on a turn. */
const typedRows = (turnId: string) =>
  db
    .select()
    .from(t.turnChoices)
    .where(and(eq(t.turnChoices.turnId, turnId), eq(t.turnChoices.typed, true)));

/** Every table, every column, as text: where the sentinel is found. */
async function tablesHolding(needle: string): Promise<string[]> {
  const tables = await db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
  `);
  const hits: string[] = [];
  for (const { table_name } of tables.rows) {
    const found = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(table_name)} t
          where to_jsonb(t)::text like ${'%' + needle + '%'}`
    );
    if ((found.rows[0]?.n ?? 0) > 0) hits.push(table_name);
  }
  return hits;
}

const typedEvents = () => captured.filter((c) => c.event.name === 'reply_typed');

describe('typable', () => {
  it('is offered to an account on a new build, on a beat of texts', async () => {
    const { sessionId } = await openBeat(account);
    expect(await typable(sessionId)).toStrictEqual({ maxLength: 280 });
  });

  it('is offered on the first story too', async () => {
    const first = await openBeat(account);
    await db
      .update(t.storylines)
      .set({ openingId: 'are_you_up' })
      .where(eq(t.storylines.id, account.storylineId));
    try {
      expect(await typable(first.sessionId)).toStrictEqual({ maxLength: 280 });
      const sent = await answer(first.sessionId, { turnId: first.turnId, text: 'omw' });
      expect(sent.status).toBe(200);
    } finally {
      await db
        .update(t.storylines)
        .set({ openingId: null })
        .where(eq(t.storylines.id, account.storylineId));
    }
  });

  it('is never offered to a guest, nor taken from one', async () => {
    signedIn = guest.id;
    const { sessionId, turnId } = await openBeat(guest);
    expect(await typable(sessionId)).toBeNull();
    const refused = await answer(sessionId, { turnId, text: `${SENTINEL} hi` });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('REPLY_NOT_TYPABLE');
    expect(await typedRows(turnId)).toEqual([]);
  });

  it('is never offered to an older build, nor taken from one', async () => {
    const { sessionId, turnId } = await openBeat(account);
    expect(await typable(sessionId, OLD_IOS)).toBeNull();
    expect(await typable(sessionId, null)).toBeNull();
    const refused = await answer(sessionId, { turnId, text: 'hi' }, OLD_IOS);
    expect(refused.body.error.code).toBe('REPLY_NOT_TYPABLE');
  });

  it('is on a DM beat only for an app that shows phone apps', async () => {
    const { sessionId, turnId } = await openBeat(account, {
      surfaces: [(await dmSurface(account)) as never],
    });
    expect(await typable(sessionId)).toStrictEqual({ maxLength: 280 });
    await expect(
      sessions.answerTypedTurn(account.id, sessionId, turnId, 'hi', {
        phoneApps: false,
        typing: true,
      })
    ).rejects.toBeInstanceOf(ReplyNotTypableError);
    const sent = await answer(sessionId, { turnId, text: 'lol same' });
    expect(sent.status).toBe(200);
  });

  it('is not on a beat with a choice that acts in an app', async () => {
    const [mayaPerson] = await db
      .select({ personId: t.characters.personId })
      .from(t.characters)
      .where(eq(t.characters.id, account.mayaId));
    const texts = {
      type: 'imessage_notifications',
      version: 1,
      payload: {
        clockTime: '1:47',
        dateLabel: null,
        notifications: [
          { characterId: account.mayaId, personId: mayaPerson.personId, text: 'come saturday' },
        ],
      },
    };
    const invite = {
      type: 'calendar_invite',
      version: 1,
      payload: {
        characterId: account.mayaId,
        personId: mayaPerson.personId,
        title: 'party at maya',
        date: '2026-12-12',
        time: '21:00',
        timeZone: 'UTC',
        approximate: true,
        place: null,
        note: null,
        going: [],
        clockTime: '1:47',
      },
    };
    const { sessionId, turnId } = await openBeat(account, {
      surfaces: [texts, invite] as never,
      choices: [
        { label: 'Text back', reply: 'sure' },
        { label: 'Accept it', act: { type: 'calendar_accept', surface: 1 } },
      ],
    });
    // The act is real: it would be shown to an app with phone apps.
    const [act] = await db
      .select({ act: t.turnChoices.act })
      .from(t.turnChoices)
      .where(and(eq(t.turnChoices.turnId, turnId), eq(t.turnChoices.orderIndex, 1)));
    expect(act.act).toMatchObject({ type: 'calendar_accept' });
    expect(await typable(sessionId)).toBeNull();
    expect((await answer(sessionId, { turnId, text: 'hi' })).body.error.code).toBe(
      'REPLY_NOT_TYPABLE'
    );
  });

  it('is not on a beat whose choices send no words', async () => {
    const { sessionId, turnId } = await openBeat(account, {
      choices: [{ label: 'Call her' }, { label: 'Put the phone down' }],
    });
    expect(await typable(sessionId)).toBeNull();
    expect((await answer(sessionId, { turnId, text: 'hi' })).body.error.code).toBe(
      'REPLY_NOT_TYPABLE'
    );
  });

  it('is not on a beat that does not open on texts', async () => {
    const { sessionId, turnId } = await openBeat(account, { surfaces: [] });
    expect(await typable(sessionId)).toBeNull();
    expect((await answer(sessionId, { turnId, text: 'hi' })).body.error.code).toBe(
      'REPLY_NOT_TYPABLE'
    );
  });

  it('is not on an ending', async () => {
    const { sessionId, turnId } = await openBeat(account, { isEnding: true, choices: [] });
    expect(await typable(sessionId)).toBeNull();
    expect((await answer(sessionId, { turnId, text: 'hi' })).body.error.code).toBe(
      'REPLY_NOT_TYPABLE'
    );
    expect(typedEvents().map((e) => e.event.properties.outcome)).toEqual(['not_typable']);
  });
});

describe('a typed reply that passes', () => {
  it("is the turn's answer, as its own choice in ink, with nothing else typed", async () => {
    const { sessionId, turnId } = await openBeat(account);
    const sent = await answer(sessionId, { turnId, text: '  ok but why are you up  ' });
    expect(sent.status).toBe(200);
    expect(sent.body.turn.typable).toBeNull();
    const own = sent.body.turn.choices.at(-1);
    expect(own).toMatchObject({
      label: TYPED_REPLY_LABEL,
      reply: 'ok but why are you up',
      typed: true,
      act: null,
    });
    const [row] = await typedRows(turnId);
    const [turn] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, turnId));
    expect(turn.selectedChoiceId).toBe(row.id);
    expect(turn.respondedAt).not.toBeNull();
    expect(typedEvents()).toEqual([
      {
        userId: account.id,
        event: {
          name: 'reply_typed',
          properties: {
            outcome: 'sent',
            length_bucket: '21_80',
            surface: 'imessage_notifications',
            turn_order: turn.turnOrder,
          },
        },
      },
    ]);
  });

  it('is answered again, the same words, with the same answer', async () => {
    const { sessionId, turnId } = await openBeat(account);
    const first = await answer(sessionId, { turnId, text: 'omw' });
    const again = await answer(sessionId, { turnId, text: ' omw ' });
    expect(again.status).toBe(200);
    expect(again.body.turn.choices.at(-1).id).toBe(first.body.turn.choices.at(-1).id);
    expect(await typedRows(turnId)).toHaveLength(1);
    // Counted once.
    expect(typedEvents()).toHaveLength(1);
  });

  it('is a conflict to answer again with other words, or a choice', async () => {
    const { sessionId, turnId, choiceId } = await openBeat(account);
    await answer(sessionId, { turnId, text: 'omw' });
    const other = await answer(sessionId, { turnId, text: 'nvm' });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('CONFLICT');
    const picked = await answer(sessionId, { turnId, choiceId });
    expect(picked.status).toBe(409);
    expect(picked.body.error.code).toBe('CONFLICT');
    expect(await typedRows(turnId)).toHaveLength(1);
  });

  it('is a conflict on a beat already answered with a choice', async () => {
    const { sessionId, turnId, choiceId } = await openBeat(account);
    await answer(sessionId, { turnId, choiceId });
    const typed = await answer(sessionId, { turnId, text: 'omw' });
    expect(typed.body.error.code).toBe('CONFLICT');
    expect(await typedRows(turnId)).toEqual([]);
  });

  it("is a 404 on another session's turn", async () => {
    const { turnId } = await openBeat(account);
    const other = await openBeat(account);
    const refused = await answer(other.sessionId, { turnId, text: 'hi' });
    expect(refused.status).toBe(404);
    expect(await typedRows(turnId)).toEqual([]);
  });
});

describe('a typed reply that is refused', () => {
  it('stores nothing when moderation asks for care, is blocked, or cannot run', async () => {
    const cases = [
      { marker: REPLY_CHECK_MARKERS.care, status: 422, code: 'REPLY_FLAGGED', flag: 'care' },
      { marker: REPLY_CHECK_MARKERS.blocked, status: 422, code: 'REPLY_FLAGGED', flag: 'blocked' },
      { marker: REPLY_CHECK_MARKERS.unchecked, status: 429, code: 'UPSTREAM_BUSY' },
    ];
    for (const { marker, status, code, flag } of cases) {
      const { sessionId, turnId } = await openBeat(account);
      const refused = await answer(sessionId, { turnId, text: `${SENTINEL} ${marker}` });
      expect(refused.status).toBe(status);
      expect(refused.body.error.code).toBe(code);
      if (flag) expect(refused.body.error.flag).toBe(flag);
      else {
        expect(refused.body.error.retryAfter).toBe(5);
        expect(refused.headers.get('Retry-After')).toBe('5');
      }
      expect(JSON.stringify(refused.body)).not.toContain(SENTINEL);
      // Still open, to answer another way.
      const [turn] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, turnId));
      expect(turn.selectedChoiceId).toBeNull();
    }
    expect(await tablesHolding(SENTINEL)).toStrictEqual([]);
    // The scan finds the words when they are there.
    const { sessionId, turnId } = await openBeat(account);
    await answer(sessionId, { turnId, text: `${SENTINEL} passes` });
    expect(await tablesHolding(SENTINEL)).toStrictEqual(['turn_choices']);
    // Held, held, unchecked, sent: care and blocked are never told apart.
    expect(typedEvents().map((e) => e.event.properties.outcome)).toEqual([
      'held',
      'held',
      'unchecked',
      'sent',
    ]);
    await db.delete(t.turnChoices).where(eq(t.turnChoices.turnId, turnId));
  });

  it('logs a held reply as a count of its kind, with no one and nothing in it', async () => {
    const { sessionId, turnId } = await openBeat(account);
    const before = logged.length;
    await answer(sessionId, { turnId, text: `${SENTINEL} ${REPLY_CHECK_MARKERS.care}` });
    const held = logged.slice(before).filter((line) => line.includes('reply_held'));
    expect(held).toEqual([JSON.stringify({ event: 'reply_held', kind: 'care' })]);
    expect(held[0]).not.toContain(account.id);
  });

  it('is a 400 on fields.text, never quoting it', async () => {
    const { sessionId, turnId, choiceId } = await openBeat(account);
    const bodies = [
      { turnId, text: '   ' },
      { turnId, text: `${SENTINEL} ${'a'.repeat(300)}` },
      { turnId, text: `${SENTINEL}\nsecond line` },
      { turnId, text: `${SENTINEL}\u2028x` },
      { turnId, text: `${SENTINEL}\u200Bx` },
    ];
    for (const body of bodies) {
      const refused = await answer(sessionId, body);
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe('VALIDATION_ERROR');
      expect(Object.keys(refused.body.error.fields)).toEqual(['text']);
      expect(JSON.stringify(refused.body)).not.toContain(SENTINEL);
    }
    for (const body of [{ turnId }, { turnId, choiceId, text: `${SENTINEL}` }]) {
      const refused = await answer(sessionId, body);
      expect(refused.status).toBe(400);
      expect(refused.body.error.fields).toMatchObject({ choiceId: expect.any(String) });
      expect(JSON.stringify(refused.body)).not.toContain(SENTINEL);
    }
    expect(await typedRows(turnId)).toEqual([]);
    // Malformed is not an attempt: nothing recorded.
    expect(typedEvents()).toEqual([]);
  });

  it('is STORY_NOT_CURRENT in a playthrough put away for their own story', async () => {
    const { sessionId, turnId } = await openBeat(account);
    await db
      .update(t.storylineSessions)
      .set({ shelvedAt: new Date() })
      .where(eq(t.storylineSessions.id, sessionId));
    const refused = await answer(sessionId, { turnId, text: 'hi' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('STORY_NOT_CURRENT');
    expect(await typedRows(turnId)).toEqual([]);
  });

  it('loses to the reply sweep setting the beat aside while it was checked', async () => {
    const { sessionId, turnId } = await openBeat(account);
    await expect(
      sessions.answerTypedTurn(account.id, sessionId, turnId, 'hi', {
        phoneApps: true,
        typing: true,
        check: async () => {
          await writer.setTurnAside(db, turnId);
          return { verdict: 'ok' };
        },
      })
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await typedRows(turnId)).toEqual([]);
    // And set aside before it was sent: the same answer, without a check.
    const refused = await answer(sessionId, { turnId, text: 'hi' });
    expect(refused.body.error.code).toBe('CONFLICT');
  });

  it('loses to a choice picked while it was checked', async () => {
    const { sessionId, turnId, choiceId } = await openBeat(account);
    await expect(
      sessions.answerTypedTurn(account.id, sessionId, turnId, 'hi', {
        phoneApps: true,
        typing: true,
        check: async () => {
          await sessions.answerTurn(account.id, turnId, choiceId);
          return { verdict: 'ok' };
        },
      })
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await typedRows(turnId)).toEqual([]);
  });

  it(`stops checking after ${REPLY_FLAG_LIMIT} flags in 10 minutes, counting no text`, async () => {
    const { sessionId, turnId } = await openBeat(account);
    for (let i = 0; i < REPLY_FLAG_LIMIT; i++) {
      const flagged = await answer(sessionId, {
        turnId,
        text: `${SENTINEL} ${i} ${REPLY_CHECK_MARKERS.blocked}`,
      });
      expect(flagged.status).toBe(422);
    }
    const limited = await answer(sessionId, { turnId, text: 'fine, hi' });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('REPLY_LIMITED');
    expect(limited.body.error.retryAfter).toBeGreaterThan(0);
    expect(limited.body.error.retryAfter).toBeLessThanOrEqual(600);
    // Only a number, under the player's id.
    const key = `replyflags:${account.id}`;
    expect(await redis('test').get(key)).toBe(String(REPLY_FLAG_LIMIT));
    expect(await redis('test').keys(`*${SENTINEL}*`)).toEqual([]);
    // A choice still answers the beat.
    const [{ id: choiceId }] = await db
      .select({ id: t.turnChoices.id })
      .from(t.turnChoices)
      .where(and(eq(t.turnChoices.turnId, turnId), eq(t.turnChoices.orderIndex, 0)));
    expect((await answer(sessionId, { turnId, choiceId })).status).toBe(200);
    // Not checked, so not counted as an attempt.
    expect(typedEvents()).toHaveLength(REPLY_FLAG_LIMIT);
  });
});

describe('analytics', () => {
  it('carries allow-listed keys and enum values only, never the words', async () => {
    const { sessionId, turnId } = await openBeat(account);
    await answer(sessionId, { turnId, text: `${SENTINEL} ${REPLY_CHECK_MARKERS.care}` });
    await answer(sessionId, { turnId, text: `${SENTINEL} ${'a'.repeat(150)}` });
    const events = typedEvents();
    expect(events.map((e) => e.event.properties.outcome)).toEqual(['held', 'sent']);
    for (const { event } of events) {
      for (const [key, value] of Object.entries(event.properties)) {
        expect(ALLOWED_PROPERTY_KEYS).toContain(key);
        if (typeof value === 'string') expect(value).toMatch(/^[a-z0-9_]+$/);
      }
      expect(JSON.stringify(event)).not.toContain(SENTINEL);
    }
    expect(events[1].event.properties.length_bucket).toBe('161_280');
  });
});

/** An error as text, all of it: message, stack, own fields and causes. */
function everything(value: unknown, depth = 0): string {
  if (depth > 5 || value == null) return String(value);
  if (value instanceof Error) {
    const own = Object.fromEntries(Object.entries(value));
    return [
      value.message,
      value.stack,
      JSON.stringify(own),
      everything((value as { cause?: unknown }).cause, depth + 1),
    ].join(' ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

describe('a typed reply that cannot be saved', () => {
  it('is a fixed 500 whose words reach neither the logs nor Sentry', async () => {
    const poison = 'failsentinel';
    // A constraint only these words break, so the insert's query fails with
    // them as its parameter, as a real database failure would.
    await db.execute(
      sql.raw(`alter table turn_choices add constraint typed_reply_fails
        check (reply is null or reply not like '%${poison}%') not valid`)
    );
    try {
      Sentry.captureException.mockClear();
      Sentry.captureMessage.mockClear();
      const { sessionId, turnId } = await openBeat(account);
      const before = logged.length;
      const failed = await answer(sessionId, { turnId, text: `${poison} ${SENTINEL}` });
      expect(failed.status).toBe(500);
      expect(failed.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      const said = [
        JSON.stringify(failed.body),
        ...logged.slice(before),
        ...Sentry.captureException.mock.calls.flat().map((v) => everything(v)),
        ...Sentry.captureMessage.mock.calls.flat().map((v) => everything(v)),
      ].join('\n');
      expect(said).not.toContain(poison);
      expect(said).not.toContain(SENTINEL);
      // Logged as a failure with its code, so it is still seen.
      expect(logged.slice(before)).toContain(
        JSON.stringify({ event: 'typed_reply_write_failed', as: '23514' })
      );
      // Nothing half-written: the beat is still open.
      expect(await typedRows(turnId)).toEqual([]);
      const [turn] = await db.select().from(t.storyTurns).where(eq(t.storyTurns.id, turnId));
      expect(turn.selectedChoiceId).toBeNull();
      expect(typedEvents()).toEqual([]);
    } finally {
      await db.execute(sql.raw('alter table turn_choices drop constraint typed_reply_fails'));
    }
  });
});

describe('the same words, twice at once', () => {
  it('answer once: one row, one event, both 200 with the same choice', async () => {
    const { sessionId, turnId } = await openBeat(account);
    const [a, b] = await Promise.all([
      answer(sessionId, { turnId, text: 'omw' }),
      answer(sessionId, { turnId, text: 'omw' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.turn.choices.at(-1)!.id).toBe(b.body.turn.choices.at(-1)!.id);
    expect(await typedRows(turnId)).toHaveLength(1);
    expect(typedEvents().map((e) => e.event.properties.outcome)).toEqual(['sent']);
  });
});

describe('typable, wherever a beat is returned', () => {
  const request = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
    new Request(`http://api.test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bramble-client': NEW_IOS, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("is on the stream's done", async () => {
    const { sessionId, turnId } = await openBeat(account);
    const response = await turnRoute.POST(
      request(`/api/v1/sessions/${sessionId}/turn`, { accept: 'text/event-stream' }),
      ctx(sessionId)
    );
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const blocks = (await response.text()).split('\n\n').filter(Boolean);
    const done = blocks.find((block) => block.startsWith('event: done'))!;
    const data = JSON.parse(done.split('\n')[1].replace('data: ', ''));
    expect(data.turn.id).toBe(turnId);
    expect(data.turn.typable).toStrictEqual({ maxLength: 280 });
  });

  it('is on POST /storylines/{id}/sessions, resuming', async () => {
    const { sessionId } = await openBeat(account);
    const response = await startRoute.POST(
      request(`/api/v1/storylines/${account.storylineId}/sessions`),
      { params: Promise.resolve({ storylineId: account.storylineId }) }
    );
    expect(response.status).toBe(201);
    const { session } = await response.json();
    expect(session.id).toBe(sessionId);
    expect(session.turn.typable).toStrictEqual({ maxLength: 280 });
  });

  it("is on /next's session once its first beat is open", async () => {
    const { sessionId } = await openBeat(account, { isEnding: true, choices: [] });
    const next = () =>
      nextRoute.POST(request(`/api/v1/sessions/${sessionId}/next`), ctx(sessionId));
    const first = await next();
    expect(first.status).toBe(201);
    const started = (await first.json()).session;
    // Its first beat, texts from someone in its cast.
    const [cast] = await db
      .select({ id: t.characters.id, personId: t.characters.personId })
      .from(t.characters)
      .innerJoin(t.persons, eq(t.persons.id, t.characters.personId))
      .where(and(eq(t.characters.storylineId, started.storylineId), eq(t.persons.isSelf, false)));
    await sessions.openTurn(account.id, started.id, {
      headline: 'A text.',
      narrativeContent: 'You read it.',
      choices: [{ label: 'Text back', reply: 'hey' }, { label: 'Leave it' }],
      surfaces: [
        {
          type: 'imessage_notifications',
          version: 1,
          payload: {
            clockTime: '9:12',
            dateLabel: null,
            notifications: [{ characterId: cast.id, personId: cast.personId, text: 'hi' }],
          },
        },
      ],
    });
    const again = (await (await next()).json()).session;
    expect(again.id).toBe(started.id);
    expect(again.turn.typable).toStrictEqual({ maxLength: 280 });
  });

  it('is null on a beat set aside for a reply', async () => {
    const { sessionId, turnId } = await openBeat(account);
    await writer.setTurnAside(db, turnId);
    expect(await typable(sessionId)).toBeNull();
  });
});

describe('the flag count', () => {
  it('is given its 10 minutes even when an earlier count was left without them', async () => {
    const key = replyFlagKey(account.id);
    // As a process that died between INCR and EXPIRE would leave it.
    await redis('test').set(key, '1');
    expect(await redis('test').ttl(key)).toBe(-1);
    const { sessionId, turnId } = await openBeat(account);
    await answer(sessionId, { turnId, text: `hi ${REPLY_CHECK_MARKERS.blocked}` });
    expect(await redis('test').get(key)).toBe('2');
    const ttl = await redis('test').ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it("doesn't move its 10 minutes with later flags", async () => {
    const key = replyFlagKey(account.id);
    const { sessionId, turnId } = await openBeat(account);
    await answer(sessionId, { turnId, text: `hi ${REPLY_CHECK_MARKERS.blocked}` });
    await redis('test').expire(key, 100);
    await answer(sessionId, { turnId, text: `hi again ${REPLY_CHECK_MARKERS.blocked}` });
    expect(await redis('test').ttl(key)).toBeLessThanOrEqual(100);
  });
});
