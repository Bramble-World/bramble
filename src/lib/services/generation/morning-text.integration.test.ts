import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

/**
 * The morning text, against a real database and the fake generator: the
 * sweep sets one for a new player who left between beats or with a beat left
 * open, the reply sweep writes it when due (free, whatever the battery),
 * setting an open beat aside, and announces it without a name, and a player
 * who comes back first has it dropped. Only Apple and analytics are stubbed.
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
vi.mock('@/lib/services/auth/auth.service', () => ({ requireCurrentUser: vi.fn() }));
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
const { duets, pushDevices, pushSends, storyTurns, storylineSessions, users } =
  await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const apns = vi.mocked(await import('../push/apns'));
const persons = await import('../persons/persons.service');
const storylines = await import('../storylines/storylines.service');
const sessions = await import('../sessions/sessions.service');
const sessionReader = await import('../sessions/sessions.reader');
const { dropMorningTextNotDue } = await import('../sessions/sessions.writer');
const { energyFor, ENERGY_LIMIT } = await import('../sessions/energy.service');
const timeline = await import('../timeline/timeline.service');
const { advanceSession } = await import('./turns.service');
const { sendHeldPushes, sweepReplies } = await import('./reply.sweep');
const { sweepMorningTexts } = await import('./morning-text.sweep');
const { MORNING_KIND } = await import('./morning-text');
const { SetAsideLostError } = await import('@/lib/utils/errors');
const auth = vi.mocked(await import('@/lib/services/auth/auth.service'));
const sessionRoute = await import('@/app/api/v1/sessions/[sessionId]/route');
const worldRoute = await import('@/app/api/v1/world/route');

const PLAYER = 'user_morning_player';
const GUEST = 'user_morning_guest';
/** 15:00 in New York: not in anyone's quiet hours. */
const AFTERNOON = new Date('2026-11-25T20:00:00Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let playerId: string;
let guestId: string;
let storylineId: string;
let mayaCharacterId: string;
let mayaPersonId: string;
let fake: ReturnType<typeof createFakeGenerator>;

async function storyFor(userId: string) {
  const storyline = await storylines.createStoryline(userId, {
    title: 'A story',
    sourceSurface: 'imessage',
    tone: 'wistful',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
  return { storylineId: storyline.id, maya: b.id, mayaPerson: maya.id };
}

/**
 * A beat from Maya, answered: texting her back (`reply`) or doing something
 * (`action`), or a plain beat. Then the player leaves: everything an hour ago.
 */
async function answeredBeat(
  userId: string,
  sessionId: string,
  how: 'reply' | 'action' | 'plain',
  ago = HOUR
) {
  const turn = await sessions.openTurn(userId, sessionId, {
    headline: 'Maya texted.',
    narrativeContent: 'Your phone lights up.',
    choices: [{ label: 'Text back', reply: 'on my way' }, { label: 'Go to her' }],
    surfaces:
      how === 'plain'
        ? []
        : [
            {
              type: 'imessage_notifications',
              version: 1,
              payload: {
                clockTime: '9:41',
                dateLabel: null,
                notifications: [
                  { characterId: mayaCharacterId, personId: mayaPersonId, text: 'you up?' },
                ],
              },
            },
          ],
  });
  await sessions.answerTurn(userId, turn.id, turn.choices[how === 'reply' ? 0 : 1].id);
  await leftAgo(sessionId, ago);
  return turn;
}

/**
 * A beat left open, unanswered, as the app leaves one (it writes the next
 * beat as soon as a choice is answered): Maya's texts (`texts`) or a plain
 * beat. An answered beat before it, then the player leaves.
 */
async function openBeat(userId: string, sessionId: string, how: 'texts' | 'plain', ago = HOUR) {
  await answeredBeat(userId, sessionId, 'action', ago);
  const turn = await sessions.openTurn(userId, sessionId, {
    headline: 'Maya wants to know where you are.',
    narrativeContent: 'Your phone lights up again.',
    choices: [{ label: 'Text back', reply: 'almost there' }, { label: 'Ignore it' }],
    surfaces:
      how === 'plain'
        ? []
        : [
            {
              type: 'imessage_notifications',
              version: 1,
              payload: {
                clockTime: '9:45',
                dateLabel: null,
                notifications: [
                  { characterId: mayaCharacterId, personId: mayaPersonId, text: 'where are you' },
                ],
              },
            },
          ],
  });
  await leftAgo(sessionId, ago);
  return turn;
}

/**
 * Moves the player's last visit to `ago` before the afternoon the reply
 * sweep runs at (which is earlier than the real clock), so whether they're
 * still with an open beat is read against it.
 */
async function lastHereBefore(sessionId: string, ago: number) {
  const at = new Date(AFTERNOON.getTime() - ago);
  await db.update(storyTurns).set({ createdAt: at }).where(eq(storyTurns.sessionId, sessionId));
  await db
    .update(storylineSessions)
    .set({ lastActiveAt: at, lastSeenAt: at })
    .where(eq(storylineSessions.id, sessionId));
}

async function leftAgo(sessionId: string, ago: number) {
  const at = new Date(Date.now() - ago);
  await db.update(storyTurns).set({ createdAt: at }).where(eq(storyTurns.sessionId, sessionId));
  await db
    .update(storylineSessions)
    .set({ lastActiveAt: at, lastSeenAt: at })
    .where(eq(storylineSessions.id, sessionId));
}

/**
 * Out of battery: twenty beats spent `ago`, in a story they've left (set
 * aside, so it's never the story told; dropped, so never current).
 */
async function spendAll(ago: number) {
  const spent = await sessions.startSession(playerId, storylineId);
  await db.insert(storyTurns).values(
    Array.from({ length: ENERGY_LIMIT }, (_, i) => ({
      sessionId: spent.id,
      turnOrder: i,
      narrativeContent: 'spent',
      createdAt: new Date(Date.now() - ago),
      setAsideAt: new Date(Date.now() - ago),
    }))
  );
  await db
    .update(storylineSessions)
    .set({ lastActiveAt: new Date(Date.now() - DAY), droppedAt: new Date() })
    .where(eq(storylineSessions.id, spent.id));
  return spent;
}

const sessionRow = async (id: string) =>
  (await db.select().from(storylineSessions).where(eq(storylineSessions.id, id)))[0];

/** Brings the morning text forward to just before the afternoon the sweep runs at. */
async function bringDue(sessionId: string) {
  await db
    .update(storylineSessions)
    .set({ replyDueAt: new Date(AFTERNOON.getTime() - MINUTE) })
    .where(eq(storylineSessions.id, sessionId));
}

beforeAll(async () => {
  await db.delete(users).where(inArray(users.clerkId, [PLAYER, GUEST]));
  [{ id: playerId }] = await db
    .insert(users)
    .values({ clerkId: PLAYER, email: 'player@morning.local' })
    .returning({ id: users.id });
  [{ id: guestId }] = await db
    .insert(users)
    .values({ isGuest: true, guestExpiresAt: new Date(Date.now() + 7 * DAY) })
    .returning({ id: users.id });
  ({ storylineId, maya: mayaCharacterId, mayaPerson: mayaPersonId } = await storyFor(playerId));
  await db.insert(pushDevices).values({
    userId: playerId,
    token: 'cd'.repeat(32),
    environment: 'production',
    timeZone: 'America/New_York',
    lastSeenAt: new Date(),
  });
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.id, [playerId, guestId]));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  await db.delete(storylineSessions).where(inArray(storylineSessions.userId, [playerId, guestId]));
  await db.delete(pushSends).where(eq(pushSends.userId, playerId));
  apns.sendPush.mockReset();
  apns.sendPush.mockResolvedValue({ kind: 'delivered' });
  tracked.length = 0;
});

describe('setting a morning text', () => {
  it('for a new player who left between beats: tomorrow, at their usual hour, once a day', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');

    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    const row = await sessionRow(session.id);
    expect(row.replyDueKind).toBe(MORNING_KIND);
    expect(row.morningTextDueAt).toEqual(row.replyDueAt);
    // Tomorrow, between 09:00 and 20:30 in New York: never in quiet hours.
    const hour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour: 'numeric',
        hourCycle: 'h23',
      }).format(row.replyDueAt!)
    );
    expect(hour).toBeGreaterThanOrEqual(9);
    expect(hour).toBeLessThanOrEqual(20);
    expect(row.replyDueAt!.getTime()).toBeGreaterThan(Date.now());
    expect(tracked).toContainEqual({
      name: 'morning_text_set',
      properties: { source: 'reply', day: 0, open_beat: false },
    });

    // Never twice: it's owed, and once dropped, today's is spent.
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
    await db
      .update(storylineSessions)
      .set({ replyDueAt: null, replyDueKind: null })
      .where(eq(storylineSessions.id, session.id));
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
  });

  it('never in a life (the life game): the same player, left the same way, is set none', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    // The session as a life's: it has a life clock.
    await db
      .update(storylineSessions)
      .set({ age: 16, stage: 1, lifeDate: '2026-12-18', lifeStartedOn: '2026-12-18' })
      .where(eq(storylineSessions.id, session.id));
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
    expect(await sessionRow(session.id)).toMatchObject({
      replyDueAt: null,
      morningTextDueAt: null,
    });

    // The control: the very same session as a story's is set one.
    await db
      .update(storylineSessions)
      .set({ age: null, stage: null, lifeDate: null, lifeStartedOn: null })
      .where(eq(storylineSessions.id, session.id));
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
  });

  it('lands where their play window opens, once it is known', async () => {
    // Twelve beats answered at 21:00, 22:00 and 23:00 in New York over the
    // last few days, in a story they've left: their window starts at 21:00.
    const earlier = await sessions.startSession(playerId, storylineId);
    const ny = (at: Date) =>
      Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/New_York',
          hour: 'numeric',
          hourCycle: 'h23',
        }).format(at)
      );
    let order = 0;
    for (let day = 2; day <= 5; day += 1) {
      for (const hour of [21, 22, 23]) {
        // `day` days ago, at `hour` in New York.
        const base = new Date(Date.now() - day * DAY);
        const answered = new Date(base.getTime() + ((hour - ny(base) + 24) % 24) * HOUR);
        await db.insert(storyTurns).values({
          sessionId: earlier.id,
          turnOrder: order,
          narrativeContent: 'earlier',
          createdAt: answered,
          respondedAt: answered,
          setAsideAt: answered,
        });
        order += 1;
      }
    }
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: new Date(Date.now() - DAY), droppedAt: new Date() })
      .where(eq(storylineSessions.id, earlier.id));

    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');

    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    const row = await sessionRow(session.id);
    // 21:00–21:30 in New York tomorrow: not 10:00–20:00 any more.
    expect(ny(row.replyDueAt!)).toBe(21);
  });

  it('out of battery, lands no sooner than their next point back', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    // Spent just now, and the reply beat besides: the first point is back within the hour.
    await spendAll(10 * MINUTE);
    const energy = await energyFor(playerId);
    expect(energy.remaining).toBe(0);
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    const row = await sessionRow(session.id);
    expect(row.replyDueAt!.getTime()).toBeGreaterThanOrEqual(energy.resetsAt!.getTime());
  });

  it('a dropped one doesn’t count: they can have one again', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    expect(await dropMorningTextNotDue(db, playerId, session.id)).toBe(true);
    expect((await sessionRow(session.id)).morningTextDueAt).toBeNull();

    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
  });

  it('never from a story-for-two partner: nobody else, no text', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'action');
    const [duet] = await db
      .insert(duets)
      .values({
        premise: 'Two sides.',
        sideAPartnerIndex: 0,
        sideBPartnerIndex: 0,
        sideAName: 'Sam',
        sideBName: 'Blossom',
        sideAStorylineId: storylineId,
        sideAPartnerCharacterId: mayaCharacterId,
      })
      .returning({ id: duets.id });
    try {
      expect(await sweepMorningTexts()).toMatchObject({ set: 0, noSender: 1 });
    } finally {
      await db.delete(duets).where(eq(duets.id, duet.id));
    }
  });

  it('says someone texts first after an action', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'action');
    await sweepMorningTexts();
    expect(tracked).toContainEqual({
      name: 'morning_text_set',
      properties: { source: 'first_text', day: 0, open_beat: false },
    });
  });

  it('for a new player who left a beat open: the one whose texts they left texts again', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await openBeat(playerId, session.id, 'texts');

    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    const row = await sessionRow(session.id);
    expect(row.replyDueKind).toBe(MORNING_KIND);
    expect(row.morningTextDueAt).toEqual(row.replyDueAt);
    expect(tracked).toContainEqual({
      name: 'morning_text_set',
      properties: { source: 'follow_up', day: 0, open_beat: true },
    });
    // The beat is still theirs to answer until the text is written.
    expect(await sessionReader.getOpenTurn(db, session.id)).not.toBeNull();
  });

  it('never with the story’s first beat open: a first beat is never set aside', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await sessions.openTurn(playerId, session.id, {
      headline: 'Maya texted.',
      narrativeContent: 'The very first beat.',
      choices: [{ label: 'a' }, { label: 'b' }],
      surfaces: [],
    });
    await leftAgo(session.id, HOUR);
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
  });

  it('never over a beat the reply sweep wrote, waiting to be read', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    const left = await openBeat(playerId, session.id, 'texts');
    await db.update(storyTurns).set({ writtenBySweep: true }).where(eq(storyTurns.id, left.id));
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
  });

  /**
   * A morning text the reply sweep writes at `now`, left open; then the player
   * is an hour away from it, with yesterday's morning text long gone, so only
   * the beat itself can keep another one from being set.
   */
  async function sweepWritesOneAndPlayerLeaves(now: Date) {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    await bringDue(session.id);
    await sweepReplies({ generator: fake, now });
    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(open).not.toBeNull();
    const [row] = await db.select().from(storyTurns).where(eq(storyTurns.id, open!.id));
    expect(row.writtenBySweep).toBe(true);
    return { session, open: open! };
  }

  async function leaveAndLookAgain(sessionId: string) {
    await leftAgo(sessionId, HOUR);
    await db
      .update(storylineSessions)
      .set({ morningTextDueAt: new Date(Date.now() - 3 * DAY) })
      .where(eq(storylineSessions.userId, playerId));
  }

  it('never over a reply the sweep wrote while notifications were off', async () => {
    await db.update(users).set({ pushEnabled: false }).where(eq(users.id, playerId));
    try {
      const { session, open } = await sweepWritesOneAndPlayerLeaves(AFTERNOON);
      expect(apns.sendPush).not.toHaveBeenCalled();
      await leaveAndLookAgain(session.id);
      expect(await sweepMorningTexts()).toMatchObject({ set: 0 });

      // The mark is what stops it: without it, this beat would be set aside.
      await db.update(storyTurns).set({ writtenBySweep: false }).where(eq(storyTurns.id, open.id));
      expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    } finally {
      await db.update(users).set({ pushEnabled: true }).where(eq(users.id, playerId));
    }
  });

  it('never over a reply whose held notification was dropped because they came back', async () => {
    // 23:00 in New York: written, its notification held for the morning.
    const night = new Date(AFTERNOON.getTime() + 8 * HOUR);
    const { session, open } = await sweepWritesOneAndPlayerLeaves(night);
    const [held] = await db.select().from(storyTurns).where(eq(storyTurns.id, open.id));
    expect(held.pushHeldUntil).not.toBeNull();

    // They opened the story; the held notification is dropped.
    await db
      .update(storylineSessions)
      .set({ lastSeenAt: new Date(Date.now() + MINUTE) })
      .where(eq(storylineSessions.id, session.id));
    expect(await sendHeldPushes(new Date(held.pushHeldUntil!.getTime() + MINUTE))).toMatchObject({
      heldSkipped: 1,
      heldSent: 0,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();

    await leaveAndLookAgain(session.id);
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
  });

  it('a plain beat left open: someone in their cast texts first', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await openBeat(playerId, session.id, 'plain');
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    expect(tracked).toContainEqual({
      name: 'morning_text_set',
      properties: { source: 'first_text', day: 0, open_beat: true },
    });
  });

  it('nothing for a player still around, between beats or with one open', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply', 30 * MINUTE);
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });

    // The next beat written at once, as the app does: open, and read 30 minutes ago.
    await advanceSession(playerId, session.id, { generator: fake });
    await leftAgo(session.id, 30 * MINUTE);
    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('nothing once a real pause is owed: it keeps priority', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    const pauseDue = new Date(Date.now() + HOUR);
    await db
      .update(storylineSessions)
      .set({ replyDueAt: pauseDue, replyDueKind: 'soon' })
      .where(eq(storylineSessions.id, session.id));

    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
    expect((await sessionRow(session.id)).replyDueKind).toBe('soon');
  });

  it('nothing from day 7 on', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    // Their first beat, in an older story, eight days ago.
    const old = await sessions.startSession(playerId, storylineId);
    const longAgo = new Date(Date.now() - 8 * DAY);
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

    expect(await sweepMorningTexts()).toMatchObject({ set: 0 });
  });

  it('never for a guest', async () => {
    const { storylineId: guestStory } = await storyFor(guestId);
    const session = await sessions.startSession(guestId, guestStory);
    const turn = await sessions.openTurn(guestId, session.id, {
      headline: null,
      narrativeContent: 'x',
      choices: [{ label: 'a' }, { label: 'b' }],
      surfaces: [],
    });
    await sessions.answerTurn(guestId, turn.id, turn.choices[0].id);
    await leftAgo(session.id, HOUR);

    await sweepMorningTexts();
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });
});

describe('delivering a morning text', () => {
  it('the person they texted back replies, waiting for a point of battery, free, announced without a name', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    await sweepMorningTexts();
    await bringDue(session.id);
    // Out of battery: twenty beats in the last few minutes.
    const spent = await spendAll(10 * MINUTE);
    expect((await energyFor(playerId)).remaining).toBe(0);

    // At 0% the app shows a charging desk with nothing to open: it waits.
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNoBattery: 1,
      morningNotified: 0,
    });
    expect(await sessionReader.getOpenTurn(db, session.id)).toBeNull();
    expect(apns.sendPush).not.toHaveBeenCalled();

    // A point comes back: the twenty were spent 2 h 10 min ago, so with an hour
    // of refill each side of their own beat (an hour ago) one point is back:
    // written, spending nothing.
    await db
      .update(storyTurns)
      .set({ createdAt: new Date(Date.now() - 2 * HOUR - 10 * MINUTE) })
      .where(eq(storyTurns.sessionId, spent.id));
    expect((await energyFor(playerId)).remaining).toBe(1);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
    });

    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(open?.surfaces[0]).toMatchObject({ type: 'imessage_notifications' });
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, open!.id));
    expect(written.free).toBe(true);
    expect((await energyFor(playerId)).remaining).toBe(1);

    // The writer was told plainly: Maya answers what they texted, first thing.
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: unknown }).reply).toMatchObject({
      fromCharacterId: mayaCharacterId,
      morning: 'reply',
    });
    expect(told?.prompt).toContain('Time has passed since the reader last played.');

    expect(apns.sendPush).toHaveBeenCalledOnce();
    const message = apns.sendPush.mock.calls[0][1];
    expect(message).toEqual({
      title: 'you’ve got a reply in your story.',
      body: 'they’re waiting on your answer.',
    });
    expect(JSON.stringify(message)).not.toContain('Maya');
    const [send] = await db
      .select()
      .from(pushSends)
      .where(and(eq(pushSends.userId, playerId), eq(pushSends.kind, 'reply_arrived')));
    expect(send).toBeDefined();

    expect(tracked).toContainEqual(
      expect.objectContaining({
        name: 'reply_arrived',
        properties: expect.objectContaining({ delay: 'tomorrow', source: 'morning' }),
      })
    );
    expect(tracked).toContainEqual(
      expect.objectContaining({
        name: 'reply_landed',
        properties: expect.objectContaining({ source: 'morning', beats_during_wait: 0 }),
      })
    );

    const row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    // Given, so it counts toward the day it landed.
    expect(row.morningTextDueAt).not.toBeNull();
  });

  it('after a plain beat, someone in their cast texts first: "a new text"', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'plain');
    await sweepMorningTexts();
    await bringDue(session.id);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
    });
    expect(apns.sendPush.mock.calls[0][1]).toEqual({
      title: 'you’ve got a new text in your story.',
      body: 'they’re waiting on your answer.',
    });
    const open = await sessionReader.getOpenTurn(db, session.id);
    const surface = open?.surfaces[0] as {
      type: string;
      notifications: Array<{ sender: { name: string } }>;
    };
    expect(surface.type).toBe('imessage_notifications');
    expect(surface.notifications.every((n) => n.sender.name === 'Maya')).toBe(true);
  });

  it('says only what was written: a beat that isn’t the text gets the usual reply wording', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    await sweepMorningTexts();
    await bringDue(session.id);
    // A writer that leaves the phone out, whatever it's told.
    const offPhone = {
      ...fake,
      run: (async (spec, vars, opts) => {
        const result = await fake.run(spec, vars, opts);
        if (!spec.name.startsWith('turn.')) return result;
        return {
          ...result,
          value: { ...(result.value as object), surfaceKind: 'none', notifications: [] },
        };
      }) as typeof fake.run,
    };

    expect(await sweepReplies({ generator: offPhone, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
    });
    expect(apns.sendPush.mock.calls[0][1]).toEqual({
      title: 'your story’s waiting on your choice.',
      body: 'pick up where you left off.',
    });
    expect(tracked.some((e) => e.name === 'reply_landed')).toBe(false);
  });

  it('a beat left open is set aside: the text written in its place, free, with "a new text"', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    const left = await openBeat(playerId, session.id, 'texts');
    await sweepMorningTexts();
    await bringDue(session.id);
    await lastHereBefore(session.id, 12 * HOUR);
    const before = (await energyFor(playerId)).remaining;

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningNotified: 1,
      morningSetAside: 1,
    });

    // Set aside as for a pause's reply: kept, unanswered, no longer the open turn.
    const [aside] = await db.select().from(storyTurns).where(eq(storyTurns.id, left.id));
    expect(aside.setAsideAt).not.toBeNull();
    expect(aside.selectedChoiceId).toBeNull();
    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(open?.id).not.toBe(left.id);
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, open!.id));
    expect(written.free).toBe(true);
    expect((await energyFor(playerId)).remaining).toBe(before);

    // Maya, whose texts they left, texts again; told what it takes the place of.
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: unknown }).reply).toMatchObject({
      fromCharacterId: mayaCharacterId,
      morning: 'follow_up',
      setAside: 'Maya wants to know where you are.',
    });
    expect(told?.prompt).toContain('never got an');
    expect((told?.vars as { reply?: { unanswered?: string[] } }).reply?.unanswered).toEqual([
      'where are you',
    ]);
    // The conversation reads as it is: the new text, then the one left
    // unanswered, newest first, both from Maya. The set-aside beat is in no
    // history, so this beat is where the thread shows what she sent.
    expect(open?.surfaces[0]).toMatchObject({
      type: 'imessage_notifications',
      notifications: [
        { sender: expect.objectContaining({ name: 'Maya' }), text: 'you there?' },
        { sender: expect.objectContaining({ name: 'Maya' }), text: 'where are you' },
      ],
    });
    const history = await sessionReader.listAnsweredTurns(db, session.id);
    expect(history.map((t) => t.id)).not.toContain(left.id);
    // The set-aside beat is out of the story told from here.
    expect(JSON.stringify(told?.vars)).not.toContain('Your phone lights up again.');

    expect(apns.sendPush).toHaveBeenCalledOnce();
    const message = apns.sendPush.mock.calls[0][1];
    expect(message).toEqual({
      title: 'you’ve got a new text in your story.',
      body: 'they’re waiting on your answer.',
    });
    expect(JSON.stringify(message)).not.toContain('Maya');
    expect(tracked).toContainEqual(
      expect.objectContaining({
        name: 'reply_landed',
        properties: expect.objectContaining({ source: 'morning', set_aside: true }),
      })
    );
    const row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.morningTextDueAt).not.toBeNull();
  });

  it.each([
    ['echoes it exactly', ['you there?', 'where are you'], ['you there?', 'where are you']],
    ['paraphrases it', ['you there?', 'where r u'], ['you there?', 'where r u', 'where are you']],
  ])(
    'the server puts what went unanswered under the follow-up, whatever the model %s',
    async (_how, wrote, stored) => {
      const session = await sessions.startSession(playerId, storylineId);
      await openBeat(playerId, session.id, 'texts');
      await sweepMorningTexts();
      await bringDue(session.id);
      await lastHereBefore(session.id, 12 * HOUR);
      const writer = {
        ...fake,
        run: (async (spec, vars, opts) => {
          const result = await fake.run(spec, vars, opts);
          if (!spec.name.startsWith('turn.')) return result;
          return {
            ...result,
            value: {
              ...(result.value as object),
              surfaceKind: 'imessage_notifications',
              notifications: wrote.map((text) => ({ senderCharacterId: mayaCharacterId, text })),
            },
          };
        }) as typeof fake.run,
      };

      expect(await sweepReplies({ generator: writer, now: AFTERNOON })).toMatchObject({
        morningSetAside: 1,
      });
      const open = await sessionReader.getOpenTurn(db, session.id);
      const surface = open?.surfaces[0] as {
        type: string;
        notifications: Array<{ sender: { name: string }; text: string }>;
      };
      expect(surface.type).toBe('imessage_notifications');
      expect(surface.notifications.map((n) => n.text)).toEqual(stored);
      expect(surface.notifications.every((n) => n.sender.name === 'Maya')).toBe(true);
    }
  );

  it('a player with the open beat now came back on their own: dropped, nothing set aside', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    const left = await openBeat(playerId, session.id, 'texts');
    await sweepMorningTexts();
    await bringDue(session.id);
    // Read five minutes before the sweep: they're with it.
    await lastHereBefore(session.id, 5 * MINUTE);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      morningPresent: 1,
      morningDropped: 1,
      morningNotified: 0,
    });
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(left.id);
    const [kept] = await db.select().from(storyTurns).where(eq(storyTurns.id, left.id));
    expect(kept.setAsideAt).toBeNull();
    expect(apns.sendPush).not.toHaveBeenCalled();
    // Dropped, so it doesn't count: once they leave again, they can have one.
    const row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.morningTextDueAt).toBeNull();
    await leftAgo(session.id, HOUR);
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
  });

  it('never sets aside a beat they came back to after the sweep read them (pauses too)', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    const left = await openBeat(playerId, session.id, 'texts');
    await sweepMorningTexts();
    await bringDue(session.id);
    // The sweep read them away; they open the app before the text is saved.
    await db
      .update(storylineSessions)
      .set({ lastSeenAt: new Date() })
      .where(eq(storylineSessions.id, session.id));

    await expect(
      advanceSession(playerId, session.id, { generator: fake, dueReply: true, setAside: left.id })
    ).rejects.toBeInstanceOf(SetAsideLostError);
    const [kept] = await db.select().from(storyTurns).where(eq(storyTurns.id, left.id));
    expect(kept.setAsideAt).toBeNull();
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(left.id);
  });

  it('a player who answers the open beat drops it: their next beat is an ordinary one', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    const left = await openBeat(playerId, session.id, 'texts');
    await sweepMorningTexts();
    await bringDue(session.id);
    // Due, but they answer it (texting Maya back) before the sweep, and the app asks for the next beat.
    await sessions.answerTurn(playerId, left.id, left.choices[0].id);
    const row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.morningTextDueAt).toBeNull();

    fake.calls.length = 0;
    const turn = await advanceSession(playerId, session.id, { generator: fake });
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, turn.id));
    expect(written.free).toBe(false);
    const told = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect((told?.vars as { reply?: unknown }).reply).toBeUndefined();
    expect(tracked.some((e) => e.name === 'reply_landed')).toBe(false);
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({ due: 0 });
  });

  it('nothing before it’s due', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    await sweepMorningTexts();

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({ due: 0 });
    expect(apns.sendPush).not.toHaveBeenCalled();
  });
});

describe('the player comes back first', () => {
  it('a beat they ask for drops it: an ordinary, paid beat, with nobody silenced', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    await sweepMorningTexts();
    expect((await sessionRow(session.id)).replyDueKind).toBe(MORNING_KIND);

    fake.calls.length = 0;
    const turn = await advanceSession(playerId, session.id, { generator: fake });
    const row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.replyDueKind).toBeNull();
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, turn.id));
    expect(written.free).toBe(false);
    const vars = fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.')).at(-1)
      ?.vars as {
      waitingOn?: unknown;
      reply?: unknown;
    };
    expect(vars.waitingOn).toBeUndefined();
    expect(vars.reply).toBeUndefined();

    // And nothing is left for the reply sweep.
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({ due: 0 });
  });

  it('reading the story drops one not yet due: GET /world and GET /sessions/{id}', async () => {
    auth.requireCurrentUser.mockResolvedValue({
      id: playerId,
      isGuest: false,
      role: 'user',
    } as never);
    const session = await sessions.startSession(playerId, storylineId);
    await openBeat(playerId, session.id, 'texts');
    await sweepMorningTexts();
    expect((await sessionRow(session.id)).replyDueKind).toBe(MORNING_KIND);

    const read = await sessionRoute.GET(new Request(`http://test/api/v1/sessions/${session.id}`), {
      params: Promise.resolve({ sessionId: session.id }),
    });
    expect(read.status).toBe(200);
    let row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.morningTextDueAt).toBeNull();

    // And the desk's read.
    await leftAgo(session.id, HOUR);
    expect(await sweepMorningTexts()).toMatchObject({ set: 1 });
    const world = await worldRoute.GET(new Request('http://test/api/v1/world'), {});
    expect(world.status).toBe(200);
    row = await sessionRow(session.id);
    expect(row.replyDueAt).toBeNull();
    expect(row.morningTextDueAt).toBeNull();
  });

  it('the turn route drops one not yet due, and leaves one that is', async () => {
    const session = await sessions.startSession(playerId, storylineId);
    await answeredBeat(playerId, session.id, 'reply');
    await sweepMorningTexts();
    expect(await dropMorningTextNotDue(db, playerId, session.id)).toBe(true);
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();

    // A real pause is never dropped this way.
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() + HOUR), replyDueKind: 'soon' })
      .where(eq(storylineSessions.id, session.id));
    expect(await dropMorningTextNotDue(db, playerId, session.id)).toBe(false);

    // A morning text already due stays: their request writes it, free.
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() - MINUTE), replyDueKind: MORNING_KIND })
      .where(eq(storylineSessions.id, session.id));
    expect(await dropMorningTextNotDue(db, playerId, session.id)).toBe(false);
    const turn = await advanceSession(playerId, session.id, { generator: fake });
    const [written] = await db.select().from(storyTurns).where(eq(storyTurns.id, turn.id));
    expect(written.free).toBe(true);
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });
});
