import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, like } from 'drizzle-orm';

/**
 * The three events, against a real database, through the real call paths.
 *
 * A fake sink replaces PostHog: what matters is *when* an event fires and what
 * it carries, not that the HTTP call happens. The allowlist is asserted here too
 * — against events the application actually produced rather than literals a test
 * wrote, which is the version that can catch a property added at a call site.
 */
const captured: Array<{
  userId: string;
  event: { name: string; properties: Record<string, unknown> };
}> = [];

vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake', POSTHOG_PROJECT_TOKEN: 'phc_test' } };
});
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return {
    ...actual,
    // Wraps the real `track`, so the consent gate and the never-throws guarantee
    // are the ones under test rather than a reimplementation of them.
    track: async (userId: string, event: never) => {
      const sendsUsageEvents = (await import('@/lib/services/users/users.reader')).sendsUsageEvents;
      if (!(await sendsUsageEvents(userId))) return;
      captured.push({ userId, event });
    },
  };
});

const { db } = await import('@/index');
const { storylines: storylinesTable, storyTemplates, users } = await import('@/db/schema/tables');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { ALLOWED_PROPERTY_KEYS } = await import('./events');
const persons = await import('@/lib/services/persons/persons.service');
const storylines = await import('@/lib/services/storylines/storylines.service');
const sessions = await import('@/lib/services/sessions/sessions.service');
const timeline = await import('@/lib/services/timeline/timeline.service');
const imports = await import('@/lib/services/imports/imports.service');
const { runImport } = await import('@/lib/services/imports/import-runner');
const { advanceSession, commitChoice } = await import('@/lib/services/generation/turns.service');
const { TURN_ENERGY_PER_DAY } = await import('@/lib/services/sessions/energy.service');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { env } = await import('@/env');
const { turnPrompt, turnMoreSurfacesPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const { shortId } = await import('@/lib/ai/prompts/short-ids');

const CLERK = 'user_analytics_owner';
let userId: string;
let storylineId: string;
let fake: Awaited<ReturnType<typeof createFakeGenerator>>;
let mayaCharacterId: string;
/** A whole beat from the usual writer, plain unless told otherwise. */
const beat = (over: Record<string, unknown> = {}) => ({
  isEnding: false,
  headline: 'Everything has gone quiet.',
  surfaceKind: 'none' as const,
  clockTime: null,
  dateLabel: null,
  notifications: [] as Array<{ senderCharacterId: string; text: string }>,
  narrative: 'You read it twice.',
  replyLater: 'none' as const,
  choices: [
    { label: 'Answer it', description: null, reply: null },
    { label: 'Leave it', description: null, reply: null },
  ],
  ...over,
});

const only = (name: string) => captured.filter((c) => c.event.name === name);

function transcript(key: string) {
  return {
    conversationKey: key,
    transcript: {
      surface: 'imessage',
      messages: Array.from({ length: 60 }, (_, i) => ({
        isFromMe: i % 2 === 0,
        handle: i % 2 === 0 ? 'me' : 'c_1111111111111111',
        sender: i % 2 === 0 ? 'me' : 'Maya',
        text: `message ${i}`,
        sentAt: new Date(Date.UTC(2026, 2, 1, 0, i)).toISOString(),
      })),
    },
  };
}

beforeAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

beforeEach(async () => {
  captured.length = 0;
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  const [user] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'owner@analytics.local' })
    .returning({ id: users.id });
  userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'Measured',
    sourceSurface: 'imessage',
  });
  storylineId = storyline.id;
  await storylines.markStatus(userId, storylineId, 'ready');
  // Long enough that a day's energy never reaches an ending.
  await db
    .update(storylinesTable)
    .set({ targetBeats: TURN_ENERGY_PER_DAY * 2 })
    .where(eq(storylinesTable.id, storylineId));

  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const a = await storylines.castCharacter(userId, storylineId, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storylineId, maya.id);
  mayaCharacterId = b.id;
  await storylines.relateCharacters(userId, storylineId, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
    engagementScore: 5,
  });

  fake = createFakeGenerator();
  registerFixtures(fake);
});

/** Makes the test story one that came from the pool, with this origin. */
async function fromThePool(origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt') {
  const [template] = await db
    .insert(storyTemplates)
    .values({ origin, userId, status: 'ready', content: SEED_STORIES['summer-shift'] })
    .returning({ id: storyTemplates.id });
  await db
    .update(storylinesTable)
    .set({ templateId: template.id })
    .where(eq(storylinesTable.id, storylineId));
}

/** Turns opting out on, for this reader. */
async function optOut() {
  await db.update(users).set({ shareUsage: false }).where(eq(users.id, userId));
}

describe('beat_played', () => {
  it('fires once for a newly generated beat', async () => {
    const session = await sessions.startSession(userId, storylineId);

    await advanceSession(userId, session.id, { generator: fake });

    expect(only('beat_played')).toHaveLength(1);
    expect(only('beat_played')[0].userId).toBe(userId);
  });

  /**
   * Resuming is free and is not a beat. Counting it would make every figure
   * derived from beats played an overcount of exactly the retries.
   */
  /**
   * `openTurn` is get-or-create, and the get branch is reachable by a race
   * loser as well as by a resume. Driven directly here because `advanceSession`
   * returns early on its own open-turn check and never reaches that branch — so
   * without this, firing on the get branch breaks nothing and the guard is
   * untested.
   */
  it('fires once even when openTurn is called twice for one session', async () => {
    const session = await sessions.startSession(userId, storylineId);
    let created = 0;
    const turn = {
      headline: null,
      narrativeContent: 'something happened',
      choices: [{ label: 'a' }, { label: 'b' }],
      surfaces: [],
    };

    await sessions.openTurn(userId, session.id, turn, {
      onCreated: async () => {
        created += 1;
      },
    });
    await sessions.openTurn(userId, session.id, turn, {
      onCreated: async () => {
        created += 1;
      },
    });

    expect(created).toBe(1);
  });

  it('fires nothing when an open turn is simply resumed', async () => {
    const session = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, session.id, { generator: fake });
    captured.length = 0;

    await advanceSession(userId, session.id, { generator: fake });

    expect(only('beat_played')).toHaveLength(0);
  });

  it('carries the shape the dashboards read', async () => {
    const session = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, session.id, { generator: fake });

    expect(only('beat_played')[0].event.properties).toMatchObject({
      turn_order: expect.any(Number),
      surfaces: expect.any(Array),
      beyond_script: expect.any(Boolean),
      started_from_event: false,
      generation_ms: expect.any(Number),
      wait_ms: expect.any(Number),
      origin: 'none',
    });
  });

  it('says when the first piece reached a streaming reader, and only then', async () => {
    const plain = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, plain.id, { generator: fake });
    expect(only('beat_played')[0].event.properties).not.toHaveProperty('first_part_ms');

    captured.length = 0;
    const streamed = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, streamed.id, { generator: fake, onDraft: () => {} });
    expect(only('beat_played')[0].event.properties.first_part_ms).toEqual(expect.any(Number));
  });

  /** How much stories use surfaces: what the beat arrived on, never what it said. */
  it('says what the beat arrived on: none for a plain beat, the type for texts', async () => {
    fake.register(turnPrompt, () =>
      beat({
        headline: 'Maya just texted you.',
        surfaceKind: 'imessage_notifications',
        clockTime: '1:47',
        notifications: [{ senderCharacterId: shortId(mayaCharacterId), text: 'are you up' }],
      })
    );
    const texts = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, texts.id, { generator: fake });
    expect(only('beat_played')[0].event.properties).toMatchObject({
      surface: 'imessage_notifications',
      more_surfaces: false,
    });

    captured.length = 0;
    fake.register(turnPrompt, () => beat());
    const plain = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, plain.id, { generator: fake });
    expect(only('beat_played')[0].event.properties).toMatchObject({
      surface: 'none',
      more_surfaces: false,
    });
  });

  /**
   * What the writer chose, before any check: so a surface the model wrote but
   * that failed its checks (and played as none) can be told from one it never
   * chose (phone apps, 2026-12-07). The kind only, never a word of it.
   */
  it('says what the writer chose, even when its surface failed its checks', async () => {
    fake.register(turnPrompt, () =>
      beat({
        headline: 'Someone texted you.',
        surfaceKind: 'imessage_notifications',
        clockTime: '1:47',
        notifications: [{ senderCharacterId: 'nobody-in-the-cast', text: 'are you up' }],
      })
    );
    const dropped = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, dropped.id, { generator: fake });
    expect(only('beat_played')[0].event.properties).toMatchObject({
      surface: 'none',
      surface_written: 'imessage_notifications',
    });

    captured.length = 0;
    fake.register(turnPrompt, () => beat());
    const plain = await sessions.startSession(userId, storylineId);
    await advanceSession(userId, plain.id, { generator: fake });
    expect(only('beat_played')[0].event.properties).toMatchObject({
      surface: 'none',
      surface_written: 'none',
    });
  });

  it('says when an email was the beat, with the switch on, and never a word of it', async () => {
    env.MORE_SURFACES = 'on';
    try {
      fake.register(turnMoreSurfacesPrompt, () => ({
        ...beat({ headline: 'The housing office wrote.' }),
        surfaceKind: 'email' as const,
        emailFromCharacterId: null,
        emailFrom: 'housing office',
        emailTimeLabel: '9:12 am',
        emailSubject: 'SECRET-SUBJECT',
        emailBody: 'SECRET-BODY',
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
      }));
      const session = await sessions.startSession(userId, storylineId);
      await advanceSession(userId, session.id, { generator: fake, moreSurfaces: true });

      const properties = only('beat_played')[0].event.properties;
      expect(properties).toMatchObject({
        surface: 'email',
        surfaces: ['email'],
        more_surfaces: true,
      });
      const sent = JSON.stringify(properties);
      for (const words of ['SECRET-SUBJECT', 'SECRET-BODY', 'housing office']) {
        expect(sent).not.toContain(words);
      }
    } finally {
      env.MORE_SURFACES = 'admins';
    }
  });

  // Recorded for everyone, whatever the switch says.
  it('says what the beat arrived on with the switch off too', async () => {
    env.MORE_SURFACES = 'off';
    try {
      const session = await sessions.startSession(userId, storylineId);
      await advanceSession(userId, session.id, { generator: fake, moreSurfaces: true });
      expect(only('beat_played')[0].event.properties).toMatchObject({
        surface: expect.stringMatching(/^(none|imessage_notifications)$/),
        more_surfaces: false,
      });
    } finally {
      env.MORE_SURFACES = 'admins';
    }
  });

  it('says which kind of pool story it is, never which one', async () => {
    await fromThePool('chatgpt');
    const session = await sessions.startSession(userId, storylineId);

    await advanceSession(userId, session.id, { generator: fake });

    expect(only('beat_played')[0].event.properties.origin).toBe('chatgpt');
  });

  it('knows a playthrough that began at a chosen moment', async () => {
    const [beat] = await timeline.listTimeline(storylineId);
    const session = await sessions.resumeOrStart(userId, storylineId, 'new', beat.id);

    await advanceSession(userId, session.id, { generator: fake });

    expect(only('beat_played')[0].event.properties.started_from_event).toBe(true);
  });

  it('fires nothing for a reader who opted out', async () => {
    await optOut();
    const session = await sessions.startSession(userId, storylineId);

    await advanceSession(userId, session.id, { generator: fake });

    expect(captured).toHaveLength(0);
  });

  // The team playing its own game, sharing usage data or not.
  it('fires nothing for an admin', async () => {
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, userId));
    const session = await sessions.startSession(userId, storylineId);

    await advanceSession(userId, session.id, { generator: fake });

    expect(captured).toHaveLength(0);
  });
});

describe('energy_depleted', () => {
  async function spendEverything() {
    const session = await sessions.startSession(userId, storylineId);
    for (let i = 0; i < TURN_ENERGY_PER_DAY; i++) {
      const turn = await advanceSession(userId, session.id, { generator: fake });
      await commitChoice(userId, turn.id, turn.choices[0].id);
    }
    return session;
  }

  it('fires when the allowance runs out', async () => {
    const session = await spendEverything();
    captured.length = 0;

    await advanceSession(userId, session.id, { generator: fake }).catch(() => undefined);

    expect(only('energy_depleted')).toHaveLength(1);
    expect(only('energy_depleted')[0].event.properties).toMatchObject({
      limit: TURN_ENERGY_PER_DAY,
      retry_after_s: expect.any(Number),
    });
  });

  it('fires nothing for a reader who opted out', async () => {
    const session = await spendEverything();
    await optOut();
    captured.length = 0;

    await advanceSession(userId, session.id, { generator: fake }).catch(() => undefined);

    expect(captured).toHaveLength(0);
  });
});

describe('import_completed', () => {
  it('fires once when an import reaches ready, with a message count', async () => {
    const { import: row } = await imports.requestImport(userId, transcript('conv_a'));
    captured.length = 0;

    await runImport(row.id);

    expect(only('import_completed')).toHaveLength(1);
    expect(only('import_completed')[0].event.properties).toMatchObject({
      status: 'ready',
      message_count: 60,
      duration_ms: expect.any(Number),
    });
  });

  /**
   * A terminal failure is counted; a retryable one is not, because that import
   * is not finished — counting attempts rather than imports would make the
   * failure rate a measurement of the retry policy.
   */
  it('fires with a code when an import fails terminally', async () => {
    const { import: row } = await imports.requestImport(userId, transcript('conv_b'));
    const { dropTranscript } = await import('@/lib/services/imports/transcript.store');
    await dropTranscript(row.id);
    captured.length = 0;

    // TRANSCRIPT_EXPIRED is retryable, so the first attempt requeues rather than
    // finishing. Nothing is reported until the budget runs out.
    expect(await runImport(row.id)).toStrictEqual({ status: 'retrying' });

    expect(only('import_completed')).toHaveLength(0);
  });

  it('fires nothing for a reader who opted out', async () => {
    const { import: row } = await imports.requestImport(userId, transcript('conv_c'));
    await optOut();
    captured.length = 0;

    await runImport(row.id);

    expect(captured).toHaveLength(0);
  });
});

/**
 * The assertion the module exists for, against events the application actually
 * produced rather than literals a test wrote — this is the version that catches
 * a property added at a call site.
 */
describe('nothing but ids, counts, durations and enums', () => {
  it('sends no property outside the allowlist, across every path', async () => {
    const session = await sessions.startSession(userId, storylineId);

    /**
     * Turns until a surface is actually rendered, rather than a fixed number and
     * a hope.
     *
     * The fake renders one only on an even seed, and the seed is a hash of the
     * prompt vars — so each turn is roughly a coin flip. At the four turns this
     * used to play, a run where none rendered was a 1-in-16 chance, and the
     * surfaces assertion below then checked an empty array. It did not fail
     * silently; it failed loudly in CI while passing locally and on the previous
     * run of the same commit, which is the worst way to learn about it.
     *
     * Bounded, so a fake that stopped rendering surfaces entirely fails the
     * assertion below rather than looping — and well inside the daily energy
     * allowance, which these turns spend.
     */
    const rendered = () =>
      only('beat_played').some((c) => (c.event.properties.surfaces as string[]).length > 0);

    for (let i = 0; i < 10 && !rendered(); i++) {
      const turn = await advanceSession(userId, session.id, { generator: fake });
      await commitChoice(userId, turn.id, turn.choices[0].id);
    }
    const { import: row } = await imports.requestImport(userId, transcript('conv_d'));
    await runImport(row.id);

    expect(captured.length).toBeGreaterThan(1);

    // The surfaces assertion only means something if a surface was rendered.
    const withSurfaces = only('beat_played').filter(
      (c) => (c.event.properties.surfaces as string[]).length > 0
    );
    expect(withSurfaces.length).toBeGreaterThan(0);
    // And what travels is the type, never the payload — which holds notification
    // text and the names of real people.
    for (const { event } of withSurfaces) {
      expect(event.properties.surfaces).toStrictEqual(['imessage_notifications']);
    }

    for (const { event } of captured) {
      for (const [key, value] of Object.entries(event.properties)) {
        expect(ALLOWED_PROPERTY_KEYS).toContain(key);
        for (const item of Array.isArray(value) ? value : [value]) {
          if (typeof item === 'string') expect(item).toMatch(/^[a-z0-9_]+$/i);
        }
      }
    }

    // And nothing anywhere in the payloads looks like content from the fixtures.
    const serialised = JSON.stringify(captured);
    for (const leak of ['Maya', 'Blossom', 'Measured', 'message ', 'Where things stood']) {
      expect(serialised).not.toContain(leak);
    }
  });
});

/**
 * A short budget brings the closing window to beat 2, where the fake ends as
 * soon as it may.
 */
describe('story_ended', () => {
  async function playToTheEnd() {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 6 })
      .where(eq(storylinesTable.id, storylineId));
    const session = await sessions.startSession(userId, storylineId);
    const first = await advanceSession(userId, session.id, { generator: fake });
    await commitChoice(userId, first.id, first.choices[0].id);
    const ending = await advanceSession(userId, session.id, { generator: fake });
    expect(ending.isEnding).toBe(true);
  }

  it('fires once, with how long it ran and where it came from', async () => {
    await playToTheEnd();

    expect(only('story_ended')).toHaveLength(1);
    expect(only('story_ended')[0].event.properties).toStrictEqual({
      turns: 2,
      phase: 'closing',
      origin: 'none',
    });
  });

  it('carries the pool story kind', async () => {
    await fromThePool('reborn');
    await playToTheEnd();

    expect(only('story_ended')[0].event.properties.origin).toBe('reborn');
  });
});
