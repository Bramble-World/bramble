import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * Settling a choice's consequences alongside the next beat (`SETTLE_ALONGSIDE`)
 * rather than after it, against the fake generator and a real database.
 *
 * The beat never waits for the settle: its model call starts with the beat's,
 * and its writes land only once the beat is written, so everything the beat
 * reads, locks and writes is exactly as when the settle came after it.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  // The blocking pause (PAUSE_STORY_GOES_ON off), so REPLY_PENDING is still refused first.
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake', PAUSE_STORY_GOES_ON: 'off' } };
});

/** Makes `assertMayPlay` refuse on a chosen call: a refusal raced in after advanceSession's own check. */
const refuse = vi.hoisted(() => ({ onCall: 0, calls: 0 }));
vi.mock('../sessions/energy.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sessions/energy.service')>();
  const { SignupRequiredError } = await import('@/lib/utils/errors');
  return {
    ...actual,
    assertMayPlay: async (userId: string) => {
      refuse.calls += 1;
      if (refuse.onCall !== 0 && refuse.calls === refuse.onCall) throw new SignupRequiredError();
      return actual.assertMayPlay(userId);
    },
  };
});

const { env } = await import('@/env');
const { db } = await import('@/index');
const {
  events,
  storylines: storylinesTable,
  storylineSessions,
  storyTurns,
  users,
} = await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { FIXTURE_TEXTING, registerFixtures, NOTHING_ABOUT_THE_READER } =
  await import('@/lib/ai/fixtures');
const { consequencePrompt } = await import('@/lib/ai/prompts/consequence.prompt');
const { turnPrompt } = await import('@/lib/ai/prompts/turn.prompt');
const sessionReader = await import('../sessions/sessions.reader');
const persons = await import('../persons/persons.service');
const storylines = await import('../storylines/storylines.service');
const sessions = await import('../sessions/sessions.service');
const timeline = await import('../timeline/timeline.service');
const { GUEST_BEAT_LIMIT } = await import('../sessions/energy.service');
const { advanceSession, commitChoice, generateTurn, settlesAlongside } =
  await import('./turns.service');
const { ReplyPendingError, SignupRequiredError, GenerationFailedError } =
  await import('@/lib/utils/errors');

type Generator = import('@/lib/ai').Generator;
type FakeGenerator = import('@/lib/ai').FakeGenerator;

const CLERK = 'user_settle_alongside';
let userId: string;
let storylineId: string;
let fake: FakeGenerator;

type Stage = 'turn' | 'consequence';

/** What happened, in order, across the beat and the settle. */
let log: string[];
/** Held until released, per prompt: a slow model. */
let holds: Partial<Record<Stage, Promise<void>>>;
/** Every call's cache key, by prompt. */
let cacheKeys: string[];
/** Opened when a prompt's first model call starts, and when one ends. */
let started: Record<Stage, Gate>;
let ended: Record<Stage, Gate>;

/** Every gate this test made, opened in `afterEach` so nothing stays held. */
let gates: Gate[];
/** Every piece of `later` work this test was handed, drained in `afterEach`. */
let pending: Array<() => Promise<unknown>>;

const stageOf = (name: string): Stage => (name.startsWith('turn') ? 'turn' : 'consequence');

/**
 * The fake, with each prompt held until its gate opens and every call logged.
 * Bound to this test's recorder when made, so a settle still running from an
 * earlier test can never write into a later test's log.
 */
function gated(inner: FakeGenerator): Generator {
  const recorder = { log, holds, cacheKeys, started, ended };
  const around = async <T>(name: string, cacheKey: string | undefined, call: () => Promise<T>) => {
    const stage = stageOf(name);
    recorder.log.push(`${stage}:start`);
    recorder.cacheKeys.push(`${name}|${cacheKey ?? ''}`);
    recorder.started[stage].open();
    await recorder.holds[stage];
    const result = await call();
    recorder.log.push(`${stage}:end`);
    recorder.ended[stage].open();
    return result;
  };
  return {
    run: (spec, vars, opts) => around(spec.name, opts?.cacheKey, () => inner.run(spec, vars, opts)),
    stream: (spec, vars, opts) =>
      around(spec.name, opts?.cacheKey, () => inner.stream(spec, vars, opts)),
  };
}

type Gate = { opened: Promise<void>; open: () => void };

function gate(): Gate {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const made = { opened, open };
  gates.push(made);
  return made;
}

/**
 * `advanceSession`'s `later`, as the route's `after` would be: collects the
 * work for the test to run, and for `afterEach` to drain if the test didn't.
 * Each piece runs once, however many times it is awaited.
 */
function laterQueue() {
  const queued: Array<() => Promise<unknown>> = [];
  const push = (work: () => Promise<unknown>) => {
    let running: Promise<unknown> | null = null;
    const once = () => (running ??= work());
    queued.push(once);
    pending.push(once);
  };
  return { queued, push };
}

/** A beat the test holds and awaits later: `afterEach` waits it out too, should the test fail first. */
function inFlight<T>(beat: Promise<T>): Promise<T> {
  pending.push(() => beat);
  return beat;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
  const [user] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'owner@settle.local', role: 'admin' })
    .returning({ id: users.id });
  userId = user.id;
  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  storylineId = storyline.id;
  await storylines.markStatus(userId, storylineId, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, {
    name: 'Maya',
    // How she texts, so a beat's \`later\` work is only the settle: a person
    // without one is given one there (texting-voices.service.ts).
    voiceProfile: { texting: FIXTURE_TEXTING[2] },
  });
  const a = await storylines.castCharacter(userId, storylineId, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storylineId, maya.id);
  await storylines.relateCharacters(userId, storylineId, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
});

beforeEach(async () => {
  env.SETTLE_ALONGSIDE = 'admins';
  // The plain consequence prompt, so each test controls what a decision writes.
  env.LIFE_STATE = 'off';
  fake = createFakeGenerator();
  registerFixtures(fake);
  // Every decision writes one beat of canon, so its writes can be seen.
  fake.register(consequencePrompt, () => ({
    aboutReader: NOTHING_ABOUT_THE_READER,
    events: [
      {
        title: 'What the choice changed',
        description: 'Maya read it twice.',
        stakes: null,
        participantCharacterIds: [],
        actorCharacterId: null,
      },
    ],
    contextEntries: [],
    relationshipStates: [],
  }));
  log = [];
  holds = {};
  cacheKeys = [];
  gates = [];
  pending = [];
  started = { turn: gate(), consequence: gate() };
  ended = { turn: gate(), consequence: gate() };
  refuse.onCall = 0;
  refuse.calls = 0;
  await db
    .update(users)
    .set({ role: 'admin', isGuest: false, guestExpiresAt: null })
    .where(eq(users.id, userId));
  await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
});

// No settle outlives its test: release every hold, then run or wait out every
// piece of `later` work, so nothing writes during the next test.
afterEach(async () => {
  for (const made of gates) made.open();
  await Promise.allSettled(pending.map((work) => work()));
});

/** A session with one beat played and answered: its consequences are owed. */
async function answered() {
  const session = await sessions.startSession(userId, storylineId);
  const turn = await generateTurn(userId, session.id, { generator: fake });
  await commitChoice(userId, turn.id, turn.choices[0].id);
  return { session, turn };
}

const owedIn = async (sessionId: string) =>
  (await sessionReader.findTurnsOwedConsequences(db, sessionId)).map((t) => t.id);

const consequenceEvents = (turnId: string) =>
  db.select().from(events).where(eq(events.triggeredByTurnId, turnId));

describe('who settles alongside', () => {
  it('is SETTLE_ALONGSIDE: admins by default, everyone with on, nobody with off', () => {
    expect(settlesAlongside(true, 'admins')).toBe(true);
    expect(settlesAlongside(false, 'admins')).toBe(false);
    // Not known (a beat already open): as before.
    expect(settlesAlongside(null, 'admins')).toBe(false);
    expect(settlesAlongside(false, 'on')).toBe(true);
    expect(settlesAlongside(null, 'on')).toBe(true);
    expect(settlesAlongside(true, 'off')).toBe(false);
  });
});

describe('settling alongside the beat', () => {
  it('starts the settle’s model call with the beat’s, and the beat never waits for it', async () => {
    const { session, turn } = await answered();
    const slow = gate();
    holds.consequence = slow.opened;
    const beatHeld = gate();
    holds.turn = beatHeld.opened;
    const { queued: later, push } = laterQueue();

    const beat = inFlight(
      advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      })
    );
    // The settle's model call is asked for while the beat's is still going.
    await started.consequence.opened;
    expect(log).not.toContain('turn:end');

    const startedAt = Date.now();
    beatHeld.open();
    const next = await beat;
    const tookMs = Date.now() - startedAt;

    // The beat is back while the settle's model call is still held.
    expect(next.id).not.toBe(turn.id);
    expect(log).not.toContain('consequence:end');
    expect(tookMs).toBeLessThan(500);
    expect(later).toHaveLength(1);
    expect(await owedIn(session.id)).toStrictEqual([turn.id]);

    slow.open();
    await later[0]();
    expect(await owedIn(session.id)).toStrictEqual([]);
    expect(await consequenceEvents(turn.id)).toHaveLength(1);
  });

  it('keeps beat latency the same with a slow settle as with none', async () => {
    const timed = async (rollout: 'on' | 'off') => {
      env.SETTLE_ALONGSIDE = rollout;
      await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
      const { session } = await answered();
      // A settle that takes 1.5 s: the beat must not wait any part of it.
      holds.consequence = wait(1500);
      const { queued: later, push } = laterQueue();
      const startedAt = Date.now();
      await advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      });
      const tookMs = Date.now() - startedAt;
      await Promise.all(later.map((work) => work()));
      return tookMs;
    };
    const after = await timed('off');
    const alongside = await timed('on');
    // Both are the beat alone: well under the settle's 1.5 s (with room for a
    // slow CI runner), and within noise of each other.
    expect(after).toBeLessThan(1000);
    expect(alongside).toBeLessThan(1000);
    expect(Math.abs(alongside - after)).toBeLessThan(500);
  });

  it('writes nothing until the beat is written, so the beat reads the canon it always did', async () => {
    const marker = `What the choice changed ${Date.now()}`;
    fake.register(consequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: marker,
          description: 'Maya read it twice.',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: null,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
    }));
    const { session, turn } = await answered();
    const slowBeat = gate();
    holds.turn = slowBeat.opened;
    const { queued: later, push } = laterQueue();

    const beat = inFlight(
      advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      })
    );
    // The settle's model call has finished while the beat's is still held…
    await ended.consequence.opened;
    await wait(100);
    // …and nothing of it has been written yet.
    expect(await consequenceEvents(turn.id)).toHaveLength(0);
    expect(await owedIn(session.id)).toStrictEqual([turn.id]);

    slowBeat.open();
    const next = await beat;
    await Promise.all(later.map((work) => work()));
    // The beat's prompt saw none of it, as when the settle came after.
    const asked = fake.foregroundCalls.filter((c) => c.promptName === 'turn.generate').at(-1)!;
    expect(asked.prompt).not.toContain(marker);
    // Written after the beat.
    const [written] = await consequenceEvents(turn.id);
    const [beatRow] = await db.select().from(storyTurns).where(eq(storyTurns.id, next.id));
    expect(written.createdAt.getTime()).toBeGreaterThanOrEqual(beatRow.createdAt.getTime());
  });

  it('uses the same cache keys as settling after the beat', async () => {
    const keysWith = async (rollout: 'on' | 'off') => {
      env.SETTLE_ALONGSIDE = rollout;
      await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
      const { session } = await answered();
      cacheKeys = [];
      await advanceSession(userId, session.id, { generator: gated(fake) });
      return cacheKeys.map((k) => k.replace(session.id, 'S')).sort();
    };
    expect(await keysWith('on')).toStrictEqual(await keysWith('off'));
  });

  it('settles every owed choice oldest first, each once', async () => {
    const session = await sessions.startSession(userId, storylineId);
    const first = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, first.id, first.choices[0].id);
    const second = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, second.id, second.choices[0].id);
    const before = fake.foregroundCalls.length;

    await advanceSession(userId, session.id, { generator: fake });

    const settled = fake.foregroundCalls
      .slice(before)
      .filter((c) => c.promptName === 'consequence.commit');
    expect(settled).toHaveLength(2);
    expect(await owedIn(session.id)).toStrictEqual([]);
    const [one] = await consequenceEvents(first.id);
    const [two] = await consequenceEvents(second.id);
    expect(one.narrativeOrder).toBeLessThan(two.narrativeOrder);
  });

  it('is exactly as before when off: the settle starts once the beat is back', async () => {
    env.SETTLE_ALONGSIDE = 'off';
    const { session, turn } = await answered();
    const { queued: later, push } = laterQueue();
    await advanceSession(userId, session.id, {
      generator: gated(fake),
      later: push,
    });
    expect(log).toStrictEqual(['turn:start', 'turn:end']);
    await later[0]();
    expect(log).toStrictEqual(['turn:start', 'turn:end', 'consequence:start', 'consequence:end']);
    expect(await owedIn(session.id)).toStrictEqual([]);
    expect(await consequenceEvents(turn.id)).toHaveLength(1);
  });

  it('is as before for a player the switch doesn’t cover', async () => {
    await db.update(users).set({ role: 'player' }).where(eq(users.id, userId));
    const { session } = await answered();
    const { queued: later, push } = laterQueue();
    await advanceSession(userId, session.id, {
      generator: gated(fake),
      later: push,
    });
    expect(log).toStrictEqual(['turn:start', 'turn:end']);
    await later[0]();
  });

  it('never fails the beat when the settle fails, and logs ids and codes only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { session, turn } = await answered();
      fake.register(consequencePrompt, () => {
        throw new GenerationFailedError(new Error('Maya said something'));
      });
      const { queued: later, push } = laterQueue();
      const next = await advanceSession(userId, session.id, {
        generator: fake,
        later: push,
      });
      expect(next.id).not.toBe(turn.id);
      await expect(Promise.all(later.map((work) => work()))).resolves.toBeDefined();
      expect(await owedIn(session.id)).toStrictEqual([turn.id]);
      const failed = warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('consequences_later_failed'));
      expect(failed).toHaveLength(1);
      expect(failed[0]).not.toContain('Maya');
    } finally {
      warn.mockRestore();
    }
  });

  it('still settles when the beat fails, so the choice is not left owed for nothing', async () => {
    const { session, turn } = await answered();
    fake.register(turnPrompt, () => {
      throw new GenerationFailedError(new Error('provider down'));
    });
    const { queued: later, push } = laterQueue();
    await expect(
      advanceSession(userId, session.id, { generator: fake, later: push })
    ).rejects.toBeInstanceOf(GenerationFailedError);
    await Promise.all(later.map((work) => work()));
    expect(await owedIn(session.id)).toStrictEqual([]);
    expect(await consequenceEvents(turn.id)).toHaveLength(1);
  });
});

describe('what is refused before anything is settled', () => {
  it('a guest at the beat limit is SIGNUP_REQUIRED, and nothing is settled', async () => {
    env.SETTLE_ALONGSIDE = 'on';
    await db
      .update(users)
      .set({
        role: 'player',
        isGuest: true,
        guestExpiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      })
      .where(eq(users.id, userId));
    const session = await sessions.startSession(userId, storylineId);
    let last = await generateTurn(userId, session.id, { generator: fake });
    for (let beat = 1; beat < GUEST_BEAT_LIMIT; beat++) {
      await commitChoice(userId, last.id, last.choices[0].id);
      last = await advanceSession(userId, session.id, { generator: fake });
    }
    await commitChoice(userId, last.id, last.choices[0].id);
    const owed = await owedIn(session.id);
    const { queued: later, push } = laterQueue();
    log = [];

    await expect(
      advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      })
    ).rejects.toBeInstanceOf(SignupRequiredError);
    expect(log).toStrictEqual([]);
    expect(later).toHaveLength(0);
    expect(await owedIn(session.id)).toStrictEqual(owed);
  });

  it('a reply not yet due is REPLY_PENDING, and nothing is settled', async () => {
    const { session, turn } = await answered();
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() + 3600_000), replyDueKind: 'soon' })
      .where(eq(storylineSessions.id, session.id));
    const { queued: later, push } = laterQueue();

    await expect(
      advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      })
    ).rejects.toBeInstanceOf(ReplyPendingError);
    expect(log).toStrictEqual([]);
    expect(later).toHaveLength(0);
    expect(await owedIn(session.id)).toStrictEqual([turn.id]);
  });
});

describe('the ending beat', () => {
  it('settles the last choice alongside the ending, and the story ends as before', async () => {
    const { session, turn } = await answered();
    // From here the story may end, and the fixture ends it as soon as it may.
    await db
      .update(storylinesTable)
      .set({ targetBeats: 2 })
      .where(eq(storylinesTable.id, storylineId));
    const slow = gate();
    holds.consequence = slow.opened;
    // The ending's model call finishes only once the settle's has started:
    // started alongside it, the settle reaches its model call while the beat is
    // still being written. (Settled after it instead, it never would.) Without
    // this the fake writes the ending faster than the settle reads its context,
    // and whether the settle had reached its model call by the time the beat
    // came back was a race.
    holds.turn = started.consequence.opened;
    const { queued: later, push } = laterQueue();

    try {
      const last = await advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      });
      expect(last.isEnding).toBe(true);
      expect(log).toContain('consequence:start');
      expect(log.indexOf('consequence:start')).toBeLessThan(log.indexOf('turn:end'));

      slow.open();
      await Promise.all(later.map((work) => work()));
      expect(await owedIn(session.id)).toStrictEqual([]);
      expect(await consequenceEvents(turn.id)).toHaveLength(1);
      const [row] = await db
        .select()
        .from(storylineSessions)
        .where(eq(storylineSessions.id, session.id));
      expect(row.endedAt).not.toBeNull();
    } finally {
      await db
        .update(storylinesTable)
        .set({ targetBeats: 20 })
        .where(eq(storylinesTable.id, storylineId));
    }
  });
});

describe('races and other paths', () => {
  it('settles nothing when the beat is refused after advanceSession’s own check', async () => {
    const { session, turn } = await answered();
    // advanceSession's check passes; generateTurn's, a moment later, refuses.
    refuse.calls = 0;
    refuse.onCall = 2;
    const { queued: later, push } = laterQueue();

    await expect(
      advanceSession(userId, session.id, {
        generator: gated(fake),
        later: push,
      })
    ).rejects.toBeInstanceOf(SignupRequiredError);
    await Promise.all(later.map((work) => work()));
    expect(log).toStrictEqual([]);
    expect(later).toHaveLength(0);
    expect(await owedIn(session.id)).toStrictEqual([turn.id]);
  });

  it('settles after a beat that was already open, as before, even with on', async () => {
    env.SETTLE_ALONGSIDE = 'on';
    const { session, turn } = await answered();
    const open = await generateTurn(userId, session.id, { generator: fake });
    const { queued: later, push } = laterQueue();
    log = [];

    const again = await advanceSession(userId, session.id, {
      generator: gated(fake),
      later: push,
    });
    expect(again.id).toBe(open.id);
    expect(log).toStrictEqual([]);
    expect(later).toHaveLength(1);
    await later[0]();
    expect(log).toStrictEqual(['consequence:start', 'consequence:end']);
    expect(await owedIn(session.id)).toStrictEqual([]);
    expect(await consequenceEvents(turn.id)).toHaveLength(1);
  });

  it('streams the beat as usual while settling alongside', async () => {
    const { session, turn } = await answered();
    const drafts: unknown[] = [];
    const { queued: later, push } = laterQueue();
    const next = await advanceSession(userId, session.id, {
      generator: fake,
      later: push,
      onDraft: (draft) => drafts.push(draft),
    });
    expect(drafts.length).toBeGreaterThan(0);
    expect(next.id).not.toBe(turn.id);
    await Promise.all(later.map((work) => work()));
    expect(await owedIn(session.id)).toStrictEqual([]);
  });

  it('without `later` (the reply sweep), returns once both the beat and the settle are done', async () => {
    const { session, turn } = await answered();
    holds.consequence = wait(300);
    await advanceSession(userId, session.id, { generator: gated(fake) });
    expect(log).toContain('consequence:end');
    expect(await owedIn(session.id)).toStrictEqual([]);
    expect(await consequenceEvents(turn.id)).toHaveLength(1);
  });
});
