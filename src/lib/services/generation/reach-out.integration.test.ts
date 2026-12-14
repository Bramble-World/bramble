import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, asc, eq, inArray, isNotNull, isNull, max } from 'drizzle-orm';

/**
 * Reach-outs (reach-out.ts), against a real database and the fake generator,
 * alongside the morning text's suite, whose path they share: for a player
 * past their first week, the sweep sets one on days 1, 3 and 7 away, from the
 * right person for the right reason; the reply sweep writes it free, at the
 * player's real local time, and announces it without a name, with the reason
 * on the analytics events. Only Apple and analytics are stubbed.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      PUSH_ENABLED: 'true',
      PAUSES_ROLLOUT: 'off',
      PHONE_APPS: 'off',
      PAUSE_STORY_GOES_ON: 'on',
    },
  };
});
vi.mock('../push/apns', () => ({ apnsConfigured: () => true, sendPush: vi.fn() }));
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

const { db } = await import('@/index');
const {
  persons: personRows,
  personStandings,
  pushDevices,
  pushSends,
  storyTurns,
  storylineSessions,
  turnSurfaces,
  users,
} = await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const apns = vi.mocked(await import('../push/apns'));
const persons = await import('../persons/persons.service');
const storylines = await import('../storylines/storylines.service');
const sessions = await import('../sessions/sessions.service');
const sessionReader = await import('../sessions/sessions.reader');
const { energyFor, ENERGY_LIMIT } = await import('../sessions/energy.service');
const timeline = await import('../timeline/timeline.service');
const { sendHeldPushes, sweepReplies } = await import('./reply.sweep');
const { sweepMorningTexts } = await import('./morning-text.sweep');
const { MORNING_KIND } = await import('./morning-text');
const { lockScreenClock, localHour } = await import('@/lib/utils/local-time');
const { dueFor } = await import('./pauses');

const PLAYER = 'user_reach_out_player';
/** Wednesday 15:00 in New York: not in anyone's quiet hours. */
const AFTERNOON = new Date('2026-11-25T20:00:00Z');
/** 03:00 the next night in New York: nothing is sent then. */
const NIGHT = new Date('2026-11-26T08:00:00Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let playerId: string;
let storylineId: string;
const maya = { characterId: '', personId: '' };
const theo = { characterId: '', personId: '' };
let fake: ReturnType<typeof createFakeGenerator>;

/** A story with Maya, Theo and Ivo, all met; and a first beat long ago, in a story since dropped. */
async function storyFor(userId: string) {
  const storyline = await storylines.createStoryline(userId, {
    title: 'A story',
    sourceSurface: 'imessage',
    tone: 'wistful',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const cast: Array<{ characterId: string; personId: string }> = [];
  for (const name of ['Maya', 'Theo', 'Ivo']) {
    const person = await persons.createPerson(userId, { name });
    const character = await storylines.castCharacter(userId, storyline.id, person.id);
    cast.push({ characterId: character.id, personId: person.id });
  }
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'The four of them had not been in one room for weeks.',
    participantCharacterIds: [a.id, ...cast.map((c) => c.characterId)],
  });
  return { storylineId: storyline.id, cast };
}

/** Their place in the player's cast: only the main cast reaches out. */
async function tier(person: { personId: string }, castTier: 'main' | 'supporting' | null) {
  await db.update(personRows).set({ castTier }).where(eq(personRows.id, person.personId));
}

/** How they stand with the player, last seen `unseen` before the afternoon. */
async function standing(
  person: { personId: string },
  values: { closeness: number; tension?: number; unseen: number }
) {
  await db.insert(personStandings).values({
    userId: playerId,
    personId: person.personId,
    closeness: values.closeness,
    trust: 50,
    tension: values.tension ?? 20,
    lastSeenAt: new Date(AFTERNOON.getTime() - values.unseen),
  });
}

function textsFrom(from: { characterId: string; personId: string }, text: string) {
  return [
    {
      type: 'imessage_notifications' as const,
      version: 1,
      payload: {
        clockTime: '9:41',
        dateLabel: null,
        notifications: [{ characterId: from.characterId, personId: from.personId, text }],
      },
    },
  ];
}

/**
 * A beat answered, then the player leaves, `ago` before the afternoon:
 * texting Maya back (`reply`), or a plain beat answered by doing something.
 */
async function answeredBeat(sessionId: string, how: 'reply' | 'plain', ago = HOUR) {
  const turn = await sessions.openTurn(playerId, sessionId, {
    headline: 'Something happened.',
    narrativeContent: 'You look up.',
    choices: [{ label: 'Text back', reply: 'on my way' }, { label: 'Go' }],
    surfaces: how === 'reply' ? textsFrom(maya, 'you up?') : [],
  });
  await sessions.answerTurn(playerId, turn.id, turn.choices[how === 'reply' ? 0 : 1].id);
  await leftBefore(sessionId, ago);
  return turn;
}

/** Moves everything in the playthrough, and the player's last visit, to `ago` before the afternoon. */
async function leftBefore(sessionId: string, ago: number) {
  const at = new Date(AFTERNOON.getTime() - ago);
  await db.update(storyTurns).set({ createdAt: at }).where(eq(storyTurns.sessionId, sessionId));
  await db
    .update(storylineSessions)
    .set({ lastActiveAt: at, lastSeenAt: at })
    .where(eq(storylineSessions.id, sessionId));
}

/** Their first beat, a month before the afternoon, in a story they've dropped: no new player. */
async function playedLongAgo() {
  const old = await sessions.startSession(playerId, storylineId);
  const longAgo = new Date(AFTERNOON.getTime() - 30 * DAY);
  await db.insert(storyTurns).values({
    sessionId: old.id,
    turnOrder: 0,
    narrativeContent: 'Long ago.',
    createdAt: longAgo,
    setAsideAt: longAgo,
  });
  await db
    .update(storylineSessions)
    .set({ lastActiveAt: longAgo, droppedAt: longAgo })
    .where(eq(storylineSessions.id, old.id));
  return old;
}

const sessionRow = async (id: string) =>
  (await db.select().from(storylineSessions).where(eq(storylineSessions.id, id)))[0];

const setEvent = () =>
  tracked.find((event) => event.name === 'morning_text_set')?.properties as
    | { source: string; reason: string; away_day: number; day: number }
    | undefined;

/** Brings the text forward to just before `at`, when the reply sweep runs. */
async function bringDue(sessionId: string, at = AFTERNOON) {
  await db
    .update(storylineSessions)
    .set({ replyDueAt: new Date(at.getTime() - MINUTE) })
    .where(eq(storylineSessions.id, sessionId));
}

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, PLAYER));
  [{ id: playerId }] = await db
    .insert(users)
    .values({ clerkId: PLAYER, email: 'player@reach-out.local' })
    .returning({ id: users.id });
  const story = await storyFor(playerId);
  storylineId = story.storylineId;
  Object.assign(maya, story.cast[0]);
  Object.assign(theo, story.cast[1]);
  await db.insert(pushDevices).values({
    userId: playerId,
    token: 'ef'.repeat(32),
    environment: 'production',
    timeZone: 'America/New_York',
    lastSeenAt: new Date(),
  });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, playerId));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  await db.delete(storylineSessions).where(eq(storylineSessions.userId, playerId));
  await db.delete(pushSends).where(eq(pushSends.userId, playerId));
  await db.delete(personStandings).where(eq(personStandings.userId, playerId));
  await db
    .update(personRows)
    .set({ castTier: null })
    .where(inArray(personRows.id, [maya.personId, theo.personId]));
  await db.update(users).set({ timeZone: null }).where(eq(users.id, playerId));
  apns.sendPush.mockReset();
  apns.sendPush.mockResolvedValue({ kind: 'delivered' });
  tracked.length = 0;
  await playedLongAgo();
});

describe('who reaches out', () => {
  it('past their first week, someone of their main cast: a reconnect, tomorrow when they usually play', async () => {
    await tier(maya, 'main');
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ looked: 1, set: 1 });
    const row = await sessionRow(session.id);
    expect(row.replyDueKind).toBe(MORNING_KIND);
    expect(row.morningTextDueAt).toEqual(row.replyDueAt);
    // Tomorrow morning in New York, at the hour everyone has without a window.
    expect(row.replyDueAt!.toISOString().slice(0, 13)).toBe('2026-11-26T15');
    expect(setEvent()).toMatchObject({
      source: 'first_text',
      reason: 'reconnect',
      away_day: 1,
      day: 30,
    });
  });

  it('only the main cast: nobody else texts first, and SQL never looks', async () => {
    await tier(maya, 'supporting');
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ looked: 0, set: 0 });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('a reply owed comes first, whoever has drifted, and whatever their tier', async () => {
    await tier(theo, 'main');
    await standing(theo, { closeness: 60, unseen: 10 * DAY });
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'reply');

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ source: 'reply', reason: 'owed_reply' });
  });

  it('then the main-cast person who has drifted most', async () => {
    await tier(maya, 'main');
    await tier(theo, 'main');
    // Maya sits at her floor and was seen an hour ago; Theo hasn't been seen in ten days.
    await standing(maya, { closeness: 30, unseen: HOUR });
    await standing(theo, { closeness: 60, unseen: 10 * DAY });
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ source: 'first_text', reason: 'drift' });
  });

  it('then unfinished business, once it has cooled; never while it is still hot', async () => {
    await tier(maya, 'main');
    await standing(maya, { closeness: 30, tension: 70, unseen: HOUR });
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');

    // Seen an hour ago, tension high: she doesn't text first, and nobody else is main.
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 0, noSender: 1 });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();

    await db
      .update(personStandings)
      .set({ lastSeenAt: new Date(AFTERNOON.getTime() - 5 * DAY) })
      .where(eq(personStandings.personId, maya.personId));
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ source: 'first_text', reason: 'unfinished' });
  });

  it('never someone who blocked the reader in this story', async () => {
    await tier(maya, 'main');
    await tier(theo, 'main');
    await standing(maya, { closeness: 30, unseen: HOUR });
    await standing(theo, { closeness: 60, unseen: 10 * DAY });
    const session = await sessions.startSession(playerId, storylineId);
    // Theo blocks the reader on a beat, and the story goes on.
    const blocking = await sessions.openTurn(playerId, session.id, {
      headline: 'Theo blocked you.',
      narrativeContent: 'The message turns green.',
      blockedByCharacterId: theo.characterId,
      choices: [{ label: 'Put the phone down' }, { label: 'Call Maya' }],
      surfaces: [],
    });
    await sessions.answerTurn(playerId, blocking.id, blocking.choices[0].id);
    await answeredBeat(session.id, 'plain');

    // Theo has drifted most, but he blocked them: Maya gets back in touch.
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ reason: 'reconnect' });

    await bringDue(session.id);
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
    });
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: unknown }).reply).toMatchObject({
      fromCharacterId: maya.characterId,
      reachOut: 'reconnect',
    });
    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(JSON.stringify(open?.surfaces)).not.toContain(theo.personId);
  });

  it('a blocked person’s unanswered reply is never owed', async () => {
    await tier(theo, 'main');
    const session = await sessions.startSession(playerId, storylineId);
    const blocking = await sessions.openTurn(playerId, session.id, {
      headline: 'Maya blocked you.',
      narrativeContent: 'The message turns green.',
      blockedByCharacterId: maya.characterId,
      choices: [{ label: 'Text back', reply: 'wait' }, { label: 'Leave it' }],
      surfaces: textsFrom(maya, 'don’t text me again'),
    });
    await sessions.answerTurn(playerId, blocking.id, blocking.choices[0].id);
    await leftBefore(session.id, HOUR);

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    // Not Maya's reply: Theo gets in touch.
    expect(setEvent()).toMatchObject({ source: 'first_text', reason: 'reconnect' });
  });
});

describe('a new player with no main cast', () => {
  /** Their first beat was `days` before the afternoon: the old story's long-ago beat moved. */
  async function firstBeat(days: number) {
    const at = new Date(AFTERNOON.getTime() - days * DAY);
    const dropped = await db
      .select({ id: storylineSessions.id })
      .from(storylineSessions)
      .where(and(eq(storylineSessions.userId, playerId), isNotNull(storylineSessions.droppedAt)));
    await db
      .update(storyTurns)
      .set({ createdAt: at })
      .where(
        inArray(
          storyTurns.sessionId,
          dropped.map((row) => row.id)
        )
      );
  }

  /** The beat's writer reads the real clock: moves every beat onto it, their first `days` ago. */
  async function ontoRealClock(sessionId: string, days: number) {
    await db
      .update(storyTurns)
      .set({ createdAt: new Date(Date.now() - HOUR) })
      .where(eq(storyTurns.sessionId, sessionId));
    const dropped = await db
      .select({ id: storylineSessions.id })
      .from(storylineSessions)
      .where(and(eq(storylineSessions.userId, playerId), isNotNull(storylineSessions.droppedAt)));
    await db
      .update(storyTurns)
      .set({ createdAt: new Date(Date.now() - days * DAY) })
      .where(
        inArray(
          storyTurns.sessionId,
          dropped.map((row) => row.id)
        )
      );
  }

  it('set on the last day of their first week, is still theirs when written after it', async () => {
    await firstBeat(6.5);
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ reason: 'first_text' });

    // Written the next day: their first beat is now over a week old.
    await ontoRealClock(session.id, 7.5);
    await bringDue(session.id);
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
    });
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: unknown }).reply).toMatchObject({ morning: 'first_text' });
    expect(tracked).toContainEqual(
      expect.objectContaining({
        name: 'reply_arrived',
        properties: expect.objectContaining({ reason: 'first_text' }),
      })
    );
  });

  it('never hears first from someone things are still hot with', async () => {
    await firstBeat(2);
    await tier(maya, 'main');
    await standing(maya, { closeness: 30, tension: 80, unseen: HOUR });
    // Seen just now by the real clock too, which the beat's writer reads.
    await db
      .update(personStandings)
      .set({ lastSeenAt: new Date() })
      .where(eq(personStandings.personId, maya.personId));
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ reason: 'first_text' });
    await ontoRealClock(session.id, 2);
    await bringDue(session.id);
    await sweepReplies({ generator: fake, now: AFTERNOON });
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: { fromCharacterId: string } }).reply?.fromCharacterId).toBe(
      theo.characterId
    );
  });
});

describe('when a reach-out is set', () => {
  /** A player with Maya in their main cast, away since `ago` before the afternoon. */
  async function away(ago: number) {
    await tier(maya, 'main');
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain', ago);
    return session;
  }

  /** A text they were given already, due at `at`, kept on a story they've since dropped. */
  async function given(at: Date) {
    await db
      .update(storylineSessions)
      .set({ morningTextDueAt: at })
      .where(
        and(eq(storylineSessions.userId, playerId), eq(storylineSessions.droppedAt, DROPPED_AT))
      );
  }
  const DROPPED_AT = new Date(AFTERNOON.getTime() - 30 * DAY);

  it('on day 3 away', async () => {
    const session = await away(2 * DAY);
    // Day 1's was given yesterday morning.
    await given(new Date('2026-11-24T15:10:00Z'));

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ away_day: 3 });
    expect((await sessionRow(session.id)).replyDueKind).toBe(MORNING_KIND);
  });

  it('never on day 2 once day 1’s was given', async () => {
    const session = await away(DAY);
    await given(new Date('2026-11-25T15:10:00Z'));

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 0, skipped: 1 });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('on day 7 away, then never again', async () => {
    const session = await away(6 * DAY);
    await given(new Date('2026-11-22T15:10:00Z'));

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ away_day: 7 });

    // A day later, with day 7's given: nothing more, however long they stay away.
    await db
      .update(storylineSessions)
      .set({ replyDueAt: null, replyDueKind: null, morningTextDueAt: null })
      .where(eq(storylineSessions.id, session.id));
    await given(new Date('2026-11-26T15:10:00Z'));
    const nextDay = new Date(AFTERNOON.getTime() + DAY);
    expect(await sweepMorningTexts({ now: nextDay })).toMatchObject({ set: 0 });
    expect(await sweepMorningTexts({ now: new Date(AFTERNOON.getTime() + 5 * DAY) })).toMatchObject(
      { looked: 0, set: 0 }
    );
  });

  it('a pause’s reply the server wrote, still unanswered, is never replaced', async () => {
    const session = await away(2 * DAY);
    // The server's own beat, but not a reach-out: a reply their choice was owed.
    const [last] = await db
      .select({ order: max(storyTurns.turnOrder) })
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, session.id));
    await db.insert(storyTurns).values({
      sessionId: session.id,
      turnOrder: (last.order ?? 0) + 1,
      narrativeContent: 'Maya replied.',
      createdAt: new Date(AFTERNOON.getTime() - DAY),
      writtenBySweep: true,
      free: true,
    });

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ looked: 0, set: 0 });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('at most one a day: none while one is still to land, on any story', async () => {
    const session = await away(HOUR);
    await given(new Date(AFTERNOON.getTime() + 3 * HOUR));

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ looked: 0, set: 0 });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('by the player’s own clock: the account’s time zone comes before the device’s', async () => {
    await db.update(users).set({ timeZone: 'Asia/Tokyo' }).where(eq(users.id, playerId));
    const session = await away(HOUR);

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    // 10:00 the next morning in Tokyo (it's already Thursday there), not New York.
    expect((await sessionRow(session.id)).replyDueAt!.toISOString().slice(0, 13)).toBe(
      '2026-11-27T01'
    );
  });
});

describe('when they usually play', () => {
  it('is read from the beats they asked for, never the ones the server wrote on its own time', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    const today = new Date();
    const at = (daysAgo: number, utcHour: number) =>
      new Date(
        Date.UTC(
          today.getUTCFullYear(),
          today.getUTCMonth(),
          today.getUTCDate() - daysAgo,
          utcHour,
          10
        )
      );
    // Three evenings of their own (set aside since, which changes nothing:
    // they were playing then); five texts the reply sweep wrote at midday,
    // four of them since set aside for the next.
    const theirs = [1, 2, 3].map((d) => at(d, 0));
    const servers = [1, 2, 3, 4, 5].map((d) => at(d, 17));
    await db.insert(storyTurns).values([
      ...theirs.map((createdAt, i) => ({
        sessionId: session.id,
        turnOrder: i + 1,
        narrativeContent: 'Theirs.',
        createdAt,
        setAsideAt: createdAt,
      })),
      ...servers.map((createdAt, i) => ({
        sessionId: session.id,
        turnOrder: i + 10,
        narrativeContent: 'The server’s.',
        createdAt,
        writtenBySweep: true,
        reachOut: true,
        setAsideAt: i < 4 ? createdAt : null,
      })),
    ]);

    const zone = 'America/New_York';
    const due = await dueFor(db, playerId, 'tomorrow');
    expect(localHour(due, zone)).toBe(localHour(theirs[0], zone));
    expect(localHour(due, zone)).not.toBe(localHour(servers[0], zone));
  });
});

describe('a later reach-out replaces one never opened', () => {
  /**
   * Maya's day-1 reach-out, written and announced `ago` before the afternoon,
   * the player away since a day before that and never back.
   */
  async function unopened(ago = 2 * DAY) {
    await tier(maya, 'main');
    await tier(theo, 'main');
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain', ago + DAY);
    const then = new Date(AFTERNOON.getTime() - ago);
    expect(await sweepMorningTexts({ now: new Date(then.getTime() - 20 * HOUR) })).toMatchObject({
      set: 1,
    });
    await bringDue(session.id, then);
    expect(await sweepReplies({ generator: fake, now: then })).toMatchObject({
      morningNotified: 1,
    });
    const first = await sessionReader.getOpenTurn(db, session.id);
    // Written when it was due, not by this test's clock.
    await db.update(storyTurns).set({ createdAt: then }).where(eq(storyTurns.id, first!.id));
    await db
      .update(storylineSessions)
      .set({ morningTextDueAt: then })
      .where(eq(storylineSessions.id, session.id));
    await db
      .update(pushDevices)
      .set({ lastSeenAt: new Date(then.getTime() - 2 * DAY) })
      .where(eq(pushDevices.userId, playerId));
    apns.sendPush.mockClear();
    tracked.length = 0;
    return { session, first: first! };
  }

  const beatsOf = (sessionId: string) =>
    db
      .select()
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, sessionId))
      .orderBy(asc(storyTurns.createdAt), asc(storyTurns.turnOrder));

  it('marks what the sweep wrote as a reach-out, and a pause’s reply never', async () => {
    const { first } = await unopened();
    const [row] = await db.select().from(storyTurns).where(eq(storyTurns.id, first.id));
    expect(row).toMatchObject({ reachOut: true, writtenBySweep: true, free: true });
  });

  it('on day 3: the earlier one is set aside, the new one written in its place, free, and only it shows', async () => {
    const { session, first } = await unopened();
    const before = (await energyFor(playerId)).remaining;

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ away_day: 3, replaces: true, open_beat: false });
    // Until it's written, the earlier one still waits.
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(first.id);

    await bringDue(session.id);
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
      morningSetAside: 1,
    });

    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(open).not.toBeNull();
    expect(open!.id).not.toBe(first.id);
    const rows = await beatsOf(session.id);
    const old = rows.find((row) => row.id === first.id)!;
    const now = rows.find((row) => row.id === open!.id)!;
    expect(old.setAsideAt).not.toBeNull();
    expect(old.selectedChoiceId).toBeNull();
    expect(now).toMatchObject({ reachOut: true, writtenBySweep: true, free: true });
    // Never two waiting.
    expect(rows.filter((row) => !row.setAsideAt && !row.selectedChoiceId)).toHaveLength(1);
    expect((await energyFor(playerId)).remaining).toBe(before);

    // The replaced one is in no history and no thread: reading the story shows only the new one.
    const state = await sessions.sessionSnapshot(playerId, session.id);
    expect(JSON.stringify(state)).not.toContain(first.id);
    expect(state.turn?.id).toBe(open!.id);
    expect(state.state).toBe('awaiting_answer');

    // One push for it, no name; the events say it took one's place.
    expect(apns.sendPush).toHaveBeenCalledOnce();
    expect(JSON.stringify(apns.sendPush.mock.calls[0][1])).not.toContain('Maya');
    expect(tracked).toContainEqual(
      expect.objectContaining({
        name: 'reply_landed',
        properties: expect.objectContaining({ source: 'morning', set_aside: true }),
      })
    );
  });

  it('the sender is chosen afresh; the same person tries again, never repeating or mentioning the first', async () => {
    const { session, first } = await unopened();
    const firstTexts = JSON.stringify(first.surfaces);
    await sweepMorningTexts({ now: AFTERNOON });
    // Not "the person whose texts they left open": that text was never seen.
    expect(setEvent()).toMatchObject({ source: 'first_text', reason: 'reconnect' });
    await bringDue(session.id);
    await sweepReplies({ generator: fake, now: AFTERNOON });

    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    const reply = (told?.vars as { reply?: Record<string, unknown> }).reply!;
    expect(reply).toMatchObject({ morning: 'first_text', reachOut: 'reconnect' });
    expect(reply.again).toBeDefined();
    expect(reply.setAside).toBeUndefined();
    expect(reply.unanswered).toBeUndefined();
    expect(told?.prompt).toContain('trying again');
    expect(told?.prompt).toContain('never repeat the earlier message');
    expect(told?.prompt).not.toContain('It interrupts what the reader was in the middle of');
    expect(firstTexts).toContain(maya.personId);
  });

  it('someone else may send it: then nothing is said of an earlier try', async () => {
    const { session } = await unopened();
    // Theo has drifted far by now; Maya hasn't.
    await standing(maya, { closeness: 30, unseen: HOUR });
    await standing(theo, { closeness: 70, unseen: 12 * DAY });
    await sweepMorningTexts({ now: AFTERNOON });
    expect(setEvent()).toMatchObject({ reason: 'drift', replaces: true });
    await ontoNow(session.id);
    await bringDue(session.id);
    await sweepReplies({ generator: fake, now: AFTERNOON });

    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    const reply = (told?.vars as { reply?: Record<string, unknown> }).reply!;
    expect(reply).toMatchObject({ fromCharacterId: theo.characterId, reachOut: 'drift' });
    expect(reply.again).toBeUndefined();
    expect(told?.prompt).not.toContain('trying again');
    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(JSON.stringify(open?.surfaces)).not.toContain(maya.characterId);
  });

  /** Standings are read by the real clock when the beat is written: seen as of now. */
  async function ontoNow(sessionId: string) {
    void sessionId;
    await db
      .update(personStandings)
      .set({ lastSeenAt: new Date(Date.now() - 12 * DAY) })
      .where(eq(personStandings.personId, theo.personId));
    await db
      .update(personStandings)
      .set({ lastSeenAt: new Date() })
      .where(eq(personStandings.personId, maya.personId));
  }

  it('not on day 2, and not twice on day 3', async () => {
    const { session } = await unopened(DAY);
    // The day it landed: the next would land on day 2.
    const dayOne = new Date(AFTERNOON.getTime() - DAY + HOUR);
    expect(await sweepMorningTexts({ now: dayOne })).toMatchObject({ set: 0 });

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ away_day: 3 });
    const due = new Date(AFTERNOON.getTime() + 20 * HOUR);
    await bringDue(session.id, due);
    await sweepReplies({ generator: fake, now: due });
    const second = await sessionReader.getOpenTurn(db, session.id);
    await db.update(storyTurns).set({ createdAt: due }).where(eq(storyTurns.id, second!.id));
    await db
      .update(storylineSessions)
      .set({ morningTextDueAt: due })
      .where(eq(storylineSessions.id, session.id));

    // The texts that would land on days 4 to 6: none.
    for (const days of [1, 2, 3]) {
      const later = new Date(AFTERNOON.getTime() + days * DAY);
      expect(await sweepMorningTexts({ now: later })).toMatchObject({ set: 0 });
    }
  });

  it('day 7 replaces day 3’s the same way, and then it stops', async () => {
    // Day 3's text landed four days ago; they left six days ago.
    const { session, first } = await unopened(4 * DAY);
    await db
      .update(storyTurns)
      .set({ createdAt: new Date(AFTERNOON.getTime() - 6 * DAY) })
      .where(and(eq(storyTurns.sessionId, session.id), isNotNull(storyTurns.selectedChoiceId)));
    await db
      .update(storylineSessions)
      .set({
        lastActiveAt: new Date(AFTERNOON.getTime() - 6 * DAY),
        lastSeenAt: new Date(AFTERNOON.getTime() - 6 * DAY),
      })
      .where(eq(storylineSessions.id, session.id));

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    expect(setEvent()).toMatchObject({ away_day: 7, replaces: true });
    const due = new Date(AFTERNOON.getTime() + 20 * HOUR);
    await bringDue(session.id, due);
    expect(await sweepReplies({ generator: fake, now: due })).toMatchObject({ morningSetAside: 1 });
    const last = await sessionReader.getOpenTurn(db, session.id);
    expect(last!.id).not.toBe(first.id);
    await db.update(storyTurns).set({ createdAt: due }).where(eq(storyTurns.id, last!.id));
    await db
      .update(storylineSessions)
      .set({ morningTextDueAt: due })
      .where(eq(storylineSessions.id, session.id));

    for (const days of [2, 3, 6]) {
      const later = new Date(AFTERNOON.getTime() + days * DAY);
      expect(await sweepMorningTexts({ now: later })).toMatchObject({ set: 0 });
    }
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(last!.id);
  });

  it.each([
    ['read the story', { lastSeenAt: new Date(AFTERNOON.getTime() - DAY) }],
    ['answered or asked for a beat', { lastActiveAt: new Date(AFTERNOON.getTime() - DAY) }],
  ])('never one they’ve been back to: they %s since', async (_name, stamp) => {
    const { session, first } = await unopened();
    await db.update(storylineSessions).set(stamp).where(eq(storylineSessions.id, session.id));

    for (const days of [0, 1, 2, 5]) {
      const later = new Date(AFTERNOON.getTime() + days * DAY);
      expect(await sweepMorningTexts({ now: later })).toMatchObject({ set: 0 });
    }
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(first.id);
  });

  it('never one they opened the app after', async () => {
    const { session, first } = await unopened();
    await db
      .update(pushDevices)
      .set({ lastSeenAt: new Date(AFTERNOON.getTime() - DAY) })
      .where(eq(pushDevices.userId, playerId));

    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 0 });
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(first.id);
  });

  it('they come back between the set and the write: the earlier one stays, the new one is dropped', async () => {
    const { session, first } = await unopened();
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    // They opened the app (no read of the story stamped yet).
    await db
      .update(pushDevices)
      .set({ lastSeenAt: new Date(AFTERNOON.getTime() + HOUR) })
      .where(eq(pushDevices.userId, playerId));
    const due = new Date(AFTERNOON.getTime() + 20 * HOUR);
    await bringDue(session.id, due);

    expect(await sweepReplies({ generator: fake, now: due })).toMatchObject({
      morningDropped: 1,
      morningPresent: 1,
    });
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(first.id);
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
    expect(apns.sendPush).not.toHaveBeenCalled();
  });

  /** The fake writer, doing `meanwhile` once, as its first beat is being written. */
  function whileWriting(meanwhile: () => Promise<unknown>) {
    let done = false;
    return {
      ...fake,
      run: (async (spec, vars, opts) => {
        if (!done && spec.name.startsWith('turn.')) {
          done = true;
          await meanwhile();
        }
        return fake.run(spec, vars, opts);
      }) as typeof fake.run,
    };
  }

  it.each([
    [
      'opened the app',
      () =>
        db
          .update(pushDevices)
          .set({ lastSeenAt: new Date() })
          .where(eq(pushDevices.userId, playerId)),
    ],
    [
      'read the story, and left again',
      (sessionId: string) =>
        db
          .update(storylineSessions)
          .set({ lastSeenAt: new Date(AFTERNOON.getTime() - DAY) })
          .where(eq(storylineSessions.id, sessionId)),
    ],
  ])(
    'they %s while the new one was being written: checked again under the lock, the earlier one stays',
    async (_name, comeBack) => {
      const { session, first } = await unopened();
      expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
      await bringDue(session.id);

      const writer = whileWriting(() => comeBack(session.id));
      expect(await sweepReplies({ generator: writer, now: AFTERNOON })).toMatchObject({
        morningDropped: 1,
        morningSetAsideLost: 1,
        morningSetAside: 0,
      });
      const [kept] = await db.select().from(storyTurns).where(eq(storyTurns.id, first.id));
      expect(kept.setAsideAt).toBeNull();
      expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(first.id);
      expect(await beatsOf(session.id)).toHaveLength(2);
      expect((await sessionRow(session.id)).replyDueAt).toBeNull();
      expect(apns.sendPush).not.toHaveBeenCalled();
    }
  );

  it('they came back and left during the run, after it read who was due: read again, the earlier one stays', async () => {
    // Another story of theirs with a text due just before: written first in the run.
    const other = await sessions.startSession(playerId, storylineId);
    await answeredBeat(other.id, 'plain', 5 * DAY);
    const { session, first } = await unopened();
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    await bringDue(session.id);
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(AFTERNOON.getTime() - 2 * MINUTE), replyDueKind: MORNING_KIND })
      .where(eq(storylineSessions.id, other.id));

    // While the other story's text is written, they read this one's reach-out
    // and leave: a day ago by the stamps, long past the ten minutes.
    const writer = whileWriting(() =>
      db
        .update(storylineSessions)
        .set({ lastSeenAt: new Date(AFTERNOON.getTime() - DAY) })
        .where(eq(storylineSessions.id, session.id))
    );
    expect(await sweepReplies({ generator: writer, now: AFTERNOON })).toMatchObject({
      due: 2,
      morningPresent: 1,
      morningSetAside: 0,
    });
    const [kept] = await db.select().from(storyTurns).where(eq(storyTurns.id, first.id));
    expect(kept.setAsideAt).toBeNull();
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(first.id);
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('texts they saw are carried through every replacement: a follow-up, the one replacing it, and a third', async () => {
    await tier(maya, 'main');
    await tier(theo, 'main');
    const SEEN = 'are we still on for friday';
    const left = new Date(AFTERNOON.getTime() - 7 * DAY);
    const session = await sessions.startSession(playerId, storylineId);
    // They texted Maya back, then read Theo's texts and left them open.
    await answeredBeat(session.id, 'reply');
    const open = await sessions.openTurn(playerId, session.id, {
      headline: 'Theo wants an answer.',
      narrativeContent: 'Your phone lights up again.',
      choices: [{ label: 'Text back', reply: 'yes' }, { label: 'Ignore it' }],
      surfaces: textsFrom(theo, SEEN),
    });
    await leftBefore(session.id, 7 * DAY);
    await db.update(pushDevices).set({ lastSeenAt: left }).where(eq(pushDevices.userId, playerId));

    /** Sets the text a day before `at`, writes it at `at`, and returns what the writer was told. */
    async function lands(at: Date) {
      tracked.length = 0;
      expect(await sweepMorningTexts({ now: new Date(at.getTime() - 20 * HOUR) })).toMatchObject({
        set: 1,
      });
      const set = setEvent() as { source: string; reason: string; replaces?: boolean };
      await bringDue(session.id, at);
      expect(await sweepReplies({ generator: fake, now: at })).toMatchObject({
        morningSetAside: 1,
      });
      const turn = (await sessionReader.getOpenTurn(db, session.id))!;
      // Written when it was due, not by this test's clock.
      await db.update(storyTurns).set({ createdAt: at }).where(eq(storyTurns.id, turn.id));
      await db
        .update(storylineSessions)
        .set({ morningTextDueAt: at })
        .where(eq(storylineSessions.id, session.id));
      const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)!;
      const surface = turn.surfaces[0] as {
        notifications: Array<{ sender: { name: string }; text: string }>;
      };
      return {
        set,
        turn,
        texts: surface.notifications.map((n) => n.text),
        from: surface.notifications.map((n) => n.sender.name),
        prompt: told.prompt,
        reply: (told.vars as { reply: Record<string, unknown> }).reply,
      };
    }

    // Day 1: Theo texts again, what they left unanswered under it.
    const one = await lands(new Date(left.getTime() + DAY));
    expect(one.set).toMatchObject({ source: 'follow_up', replaces: false });
    expect(one.texts).toEqual(['you there?', SEEN]);
    expect(one.reply.again).toBeUndefined();

    // Days 3 and 7: each takes the last one's place, and still carries it.
    for (const day of [3, 7]) {
      const next = await lands(new Date(left.getTime() + day * DAY));
      expect(next.set).toMatchObject({ source: 'follow_up', reason: 'owed_reply', replaces: true });
      expect(next.reply).toMatchObject({
        fromCharacterId: theo.characterId,
        morning: 'follow_up',
        unanswered: [SEEN],
        // Only what they never opened is called that: never the texts they saw.
        again: { earlier: ['you there?'] },
      });
      expect(next.texts).toEqual(['you there?', SEEN]);
      expect(next.from).toEqual(['Theo', 'Theo']);
      expect(next.prompt).toContain('never opened');
      expect(next.prompt).toContain('went unanswered, newest first');
    }

    // One beat waiting; the beat they left and the two replaced are set aside.
    const rows = await beatsOf(session.id);
    expect(rows.filter((row) => row.setAsideAt)).toHaveLength(3);
    expect(rows.filter((row) => !row.setAsideAt && !row.selectedChoiceId)).toHaveLength(1);
    expect(rows.find((row) => row.id === open.id)?.setAsideAt).not.toBeNull();
    const state = await sessions.sessionSnapshot(playerId, session.id);
    expect(JSON.stringify(state.turn)).toContain(SEEN);
  });

  it('a beat that takes one’s place says so on its events, so it can be told from a first one', async () => {
    const { session } = await unopened();
    await sweepMorningTexts({ now: AFTERNOON });
    await bringDue(session.id);
    tracked.length = 0;
    await sweepReplies({ generator: fake, now: AFTERNOON });

    for (const name of ['beat_played', 'reply_landed', 'reply_arrived']) {
      const events = tracked.filter((event) => event.name === name);
      expect(events, name).toHaveLength(1);
      expect(events[0].properties, name).toMatchObject({ replaces: true });
    }
    expect(JSON.stringify(tracked)).not.toContain('Maya');
  });

  it('a first one’s events carry no `replaces`', async () => {
    await tier(maya, 'main');
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');
    await sweepMorningTexts({ now: AFTERNOON });
    await bringDue(session.id);
    tracked.length = 0;
    await sweepReplies({ generator: fake, now: AFTERNOON });

    for (const name of ['beat_played', 'reply_landed', 'reply_arrived']) {
      const [event] = tracked.filter((e) => e.name === name);
      expect(event, name).toBeDefined();
      expect(event.properties, name).not.toHaveProperty('replaces');
    }
  });

  it('a notification still held for the replaced one is never sent', async () => {
    const { session, first } = await unopened();
    const until = new Date(AFTERNOON.getTime() + 30 * HOUR);
    await db
      .update(storyTurns)
      .set({
        pushHeldUntil: until,
        pushHeldMessage: { title: 'you’ve got a new text in your story.', body: 'b' },
      })
      .where(eq(storyTurns.id, first.id));
    await sweepMorningTexts({ now: AFTERNOON });
    await bringDue(session.id);
    await sweepReplies({ generator: fake, now: AFTERNOON });
    apns.sendPush.mockClear();

    expect(await sendHeldPushes(new Date(until.getTime() + MINUTE))).toMatchObject({
      heldSent: 0,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
    const [old] = await db.select().from(storyTurns).where(eq(storyTurns.id, first.id));
    expect(old.pushHeldUntil).toBeNull();
  });

  it('answering the new one moves the story on from it, the replaced one never back', async () => {
    const { session, first } = await unopened();
    await sweepMorningTexts({ now: AFTERNOON });
    await bringDue(session.id);
    await sweepReplies({ generator: fake, now: AFTERNOON });
    const open = await sessionReader.getOpenTurn(db, session.id);
    await sessions.answerTurn(playerId, open!.id, open!.choices[0].id);

    const { advanceSession } = await import('./turns.service');
    const next = await advanceSession(playerId, session.id, { generator: fake });
    expect(next.id).not.toBe(first.id);
    const waiting = await db
      .select({ id: storyTurns.id })
      .from(storyTurns)
      .where(
        and(
          eq(storyTurns.sessionId, session.id),
          isNull(storyTurns.setAsideAt),
          isNull(storyTurns.selectedChoiceId)
        )
      );
    expect(waiting.map((row) => row.id)).toEqual([next.id]);
  });
});

describe('delivering a reach-out', () => {
  async function driftedTheo() {
    await tier(maya, 'main');
    await tier(theo, 'main');
    await standing(maya, { closeness: 30, unseen: HOUR });
    await standing(theo, { closeness: 60, unseen: 10 * DAY });
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(session.id, 'plain');
    expect(await sweepMorningTexts({ now: AFTERNOON })).toMatchObject({ set: 1 });
    return session;
  }

  it('free, from the one who drifted, at the real local time, announced without a name', async () => {
    const session = await driftedTheo();
    await bringDue(session.id);
    const before = (await energyFor(playerId)).remaining;
    expect(before).toBe(ENERGY_LIMIT);
    const clockBefore = lockScreenClock(new Date(), 'America/New_York');

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
    });
    const clockAfter = lockScreenClock(new Date(), 'America/New_York');

    const open = await sessionReader.getOpenTurn(db, session.id);
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, open!.id));
    expect(written.free).toBe(true);
    expect(written.writtenBySweep).toBe(true);
    expect((await energyFor(playerId)).remaining).toBe(before);

    // The writer was told who reaches out and why, and never to guilt them.
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: unknown }).reply).toMatchObject({
      fromCharacterId: theo.characterId,
      morning: 'first_text',
      reachOut: 'drift',
    });
    expect(told?.prompt).toContain('## Theo reaches out');
    expect(told?.prompt).toContain('never guilt');

    // Theo's texts, at the time it really is where the player is: not the model's clock.
    const [surface] = await db
      .select()
      .from(turnSurfaces)
      .where(and(eq(turnSurfaces.turnId, open!.id), eq(turnSurfaces.position, 0)));
    const payload = surface.payload as {
      clockTime: string;
      dateLabel: string;
      notifications: Array<{ characterId: string }>;
    };
    expect(payload.notifications[0].characterId).toBe(theo.characterId);
    expect([clockBefore.clockTime, clockAfter.clockTime]).toContain(payload.clockTime);
    expect([clockBefore.dateLabel, clockAfter.dateLabel]).toContain(payload.dateLabel);

    expect(apns.sendPush).toHaveBeenCalledOnce();
    const message = apns.sendPush.mock.calls[0][1];
    expect(message).toEqual({
      title: 'you’ve got a new text in your story.',
      body: 'they’re waiting on your answer.',
    });
    expect(JSON.stringify(message)).not.toContain('Theo');

    // The reason is on every event, as a code; never who.
    for (const name of ['reply_arrived', 'reply_landed', 'push_sent']) {
      expect(tracked).toContainEqual(
        expect.objectContaining({
          name,
          properties: expect.objectContaining({ reason: 'drift' }),
        })
      );
    }
    expect(JSON.stringify(tracked)).not.toContain('Theo');
    expect(JSON.stringify(tracked)).not.toContain(theo.personId);
    expect(JSON.stringify(tracked)).not.toContain(theo.characterId);
  });

  it('shows the account’s time zone’s clock when the app has sent one', async () => {
    await db.update(users).set({ timeZone: 'Asia/Tokyo' }).where(eq(users.id, playerId));
    const session = await driftedTheo();
    await bringDue(session.id);
    const before = lockScreenClock(new Date(), 'Asia/Tokyo');
    await sweepReplies({ generator: fake, now: AFTERNOON });
    const after = lockScreenClock(new Date(), 'Asia/Tokyo');

    const open = await sessionReader.getOpenTurn(db, session.id);
    const [surface] = await db
      .select()
      .from(turnSurfaces)
      .where(and(eq(turnSurfaces.turnId, open!.id), eq(turnSurfaces.position, 0)));
    const payload = surface.payload as { clockTime: string; dateLabel: string };
    expect([before.clockTime, after.clockTime]).toContain(payload.clockTime);
    expect([before.dateLabel, after.dateLabel]).toContain(payload.dateLabel);
  });

  it('written at night, its notification waits for a good moment and keeps its reason', async () => {
    const session = await driftedTheo();
    await bringDue(session.id, NIGHT);

    expect(await sweepReplies({ generator: fake, now: NIGHT })).toMatchObject({
      morningWritten: 1,
      morningHeld: 1,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
    const open = await sessionReader.getOpenTurn(db, session.id);
    const [held] = await db.select().from(storyTurns).where(eq(storyTurns.id, open!.id));
    expect(held.pushHeldMessage).toMatchObject({ reason: 'drift' });
    expect(JSON.stringify(held.pushHeldMessage)).not.toContain('Theo');

    expect(await sendHeldPushes(new Date(held.pushHeldUntil!.getTime() + MINUTE))).toMatchObject({
      heldSent: 1,
    });
    expect(tracked).toContainEqual(
      expect.objectContaining({
        name: 'push_sent',
        properties: expect.objectContaining({ kind: 'reply_arrived', reason: 'drift' }),
      })
    );
  });

  it('a player who comes back first has it dropped, and it doesn’t use up the day', async () => {
    const session = await driftedTheo();
    // Still to land, by the real clock a request reads.
    const tomorrow = new Date(Date.now() + DAY);
    await db
      .update(storylineSessions)
      .set({ replyDueAt: tomorrow, morningTextDueAt: tomorrow })
      .where(eq(storylineSessions.id, session.id));
    // They ask for a beat before it's due: an ordinary, paid one.
    const { advanceSession } = await import('./turns.service');
    const turn = await advanceSession(playerId, session.id, { generator: fake });
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, turn.id));
    expect(written.free).toBe(false);
    const row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.morningTextDueAt).toBeNull();
    expect(tracked.some((event) => event.name === 'reply_landed')).toBe(false);
  });
});
