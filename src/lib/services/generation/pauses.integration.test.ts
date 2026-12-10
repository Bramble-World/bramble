import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';

/**
 * The story texts you, against a real database and the fake generator: a beat
 * that pauses, the answer that sets the reply's due time, the turn refused
 * until then, and the sweep that writes the reply and announces it. Only Apple
 * is stubbed.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      PUSH_ENABLED: 'true',
      PAUSES_ROLLOUT: 'admins',
      // Phone apps (DMs) only where a test turns them on.
      PHONE_APPS: 'off',
      PAUSE_STORY_GOES_ON: 'on',
    },
  };
});
vi.mock('../push/apns', () => ({ apnsConfigured: () => true, sendPush: vi.fn() }));

const { db } = await import('@/index');
const { env: realEnv } = await import('@/env');
const env = realEnv as {
  PHONE_APPS: 'admins' | 'on' | 'off';
  PAUSE_STORY_GOES_ON: 'on' | 'off';
};
const { shortId } = await import('@/lib/ai/prompts/short-ids');
const {
  characters,
  duetCrossings,
  duets,
  persons: personRows,
  pushDevices,
  pushSends,
  storyTurns,
  storylineSessions,
  turnChoices,
  users,
} = await import('@/db/schema/tables');
const { ConflictError, ReplyPendingError, SetAsideLostError } = await import('@/lib/utils/errors');
const sessionReader = await import('../sessions/sessions.reader');
const { assembleSessionContext } = await import('./context.reader');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const apns = vi.mocked(await import('../push/apns'));
const persons = await import('../persons/persons.service');
const storylines = await import('../storylines/storylines.service');
const sessions = await import('../sessions/sessions.service');
const timeline = await import('../timeline/timeline.service');
const { advanceSession, commitChoice } = await import('./turns.service');
const { sweepReplies } = await import('./reply.sweep');
const { PAUSE_MIN_BEATS } = await import('./pauses');

const ADMIN = 'user_pauses_admin';
const PLAYER = 'user_pauses_player';
/** 15:00 in New York, so the sweep isn't in anyone's quiet hours. */
const AFTERNOON = new Date('2026-11-25T20:00:00Z');
const MINUTE = 60 * 1000;

let adminId: string;
let playerId: string;
let storylineId: string;
let playerStorylineId: string;
let fake: ReturnType<typeof createFakeGenerator>;

async function storyFor(userId: string): Promise<string> {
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
  return storyline.id;
}

/** Plays beats until one pauses, or `max` are played; returns the paused one, answered. */
async function playToPause(sessionId: string, max = PAUSE_MIN_BEATS + 2, pauses = true) {
  for (let i = 0; i < max; i += 1) {
    // As from iOS build 40 and later, the only app the route lets pause.
    const turn = await advanceSession(adminId, sessionId, { generator: fake, pauses });
    await commitChoice(adminId, turn.id, turn.choices[0].id);
    const [row] = await db
      .select({ replyLater: storyTurns.replyLater })
      .from(storyTurns)
      .where(eq(storyTurns.id, turn.id));
    if (row.replyLater) return { turn, beat: i + 1, kind: row.replyLater };
  }
  return null;
}

/**
 * A first beat three days ago, so the reader is past their first day (no pause
 * before it). Set aside, so it's never the open turn nor in any story told.
 */
async function playedLongAgo(userId: string, storyId: string) {
  const old = await sessions.startSession(userId, storyId);
  const longAgo = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
  await db.insert(storyTurns).values({
    sessionId: old.id,
    turnOrder: 0,
    narrativeContent: 'Long ago.',
    createdAt: longAgo,
    setAsideAt: longAgo,
  });
}

const sessionRow = async (id: string) =>
  (await db.select().from(storylineSessions).where(eq(storylineSessions.id, id)))[0];

beforeAll(async () => {
  await db.delete(users).where(inArray(users.clerkId, [ADMIN, PLAYER]));
  [{ id: adminId }] = await db
    .insert(users)
    .values({ clerkId: ADMIN, email: 'admin@pauses.local', role: 'admin' })
    .returning({ id: users.id });
  [{ id: playerId }] = await db
    .insert(users)
    .values({ clerkId: PLAYER, email: 'player@pauses.local' })
    .returning({ id: users.id });
  storylineId = await storyFor(adminId);
  playerStorylineId = await storyFor(playerId);
  await db.insert(pushDevices).values({
    userId: adminId,
    token: 'ab'.repeat(32),
    environment: 'production',
    timeZone: 'America/New_York',
    lastSeenAt: new Date(),
  });
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.clerkId, [ADMIN, PLAYER]));
});

beforeEach(async () => {
  env.PHONE_APPS = 'off';
  env.PAUSE_STORY_GOES_ON = 'on';
  fake = createFakeGenerator();
  registerFixtures(fake);
  await db.delete(storylineSessions).where(inArray(storylineSessions.userId, [adminId, playerId]));
  await playedLongAgo(adminId, storylineId);
  apns.sendPush.mockReset();
  apns.sendPush.mockResolvedValue({ kind: 'delivered' });
});

describe('a story that pauses', () => {
  it('never on the reader’s first day, however many beats they play', async () => {
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, adminId));
    const session = await sessions.startSession(adminId, storylineId);
    expect(await playToPause(session.id)).toBeNull();
  });

  it('pauses only once the reader has played a good session, and stores why', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    const paused = await playToPause(session.id);

    expect(paused?.beat).toBe(PAUSE_MIN_BEATS + 1);
    expect(paused?.kind).toBe('soon');
  });

  it('with the switch off, sets the reply due on the answer, and refuses the next beat until then', async () => {
    env.PAUSE_STORY_GOES_ON = 'off';
    const session = await sessions.startSession(adminId, storylineId);
    const before = Date.now();
    await playToPause(session.id);

    const row = await sessionRow(session.id);
    expect(row.replyDueKind).toBe('soon');
    const wait = row.replyDueAt!.getTime() - before;
    expect(wait).toBeGreaterThan(29 * MINUTE);

    await expect(advanceSession(adminId, session.id, { generator: fake })).rejects.toBeInstanceOf(
      ReplyPendingError
    );
    const turns = await db
      .select({ id: storyTurns.id })
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, session.id));
    expect(turns).toHaveLength(PAUSE_MIN_BEATS + 1);
  });

  it('goes on around the wait: beats are written, never pause, and keep the reply owed', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    const owed = await sessionRow(session.id);
    expect(owed.replyDueAt).not.toBeNull();

    for (let i = 0; i < 2; i += 1) {
      const turn = await advanceSession(adminId, session.id, { generator: fake, pauses: true });
      const [row] = await db
        .select({ replyLater: storyTurns.replyLater })
        .from(storyTurns)
        .where(eq(storyTurns.id, turn.id));
      expect(row.replyLater).toBeNull();
      await commitChoice(adminId, turn.id, turn.choices[0].id);
    }
    const during = await sessionRow(session.id);
    expect(during.replyDueAt?.getTime()).toBe(owed.replyDueAt?.getTime());

    // Once it's due, the next beat written is the reply, and clears it.
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() - MINUTE) })
      .where(eq(storylineSessions.id, session.id));
    await advanceSession(adminId, session.id, { generator: fake, pauses: true });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it("never pauses for an app that can't show it", async () => {
    const session = await sessions.startSession(adminId, storylineId);
    expect(await playToPause(session.id, PAUSE_MIN_BEATS + 2, false)).toBeNull();
  });

  it('pauses at most once a day', async () => {
    const first = await sessions.startSession(adminId, storylineId);
    await playToPause(first.id);
    const second = await sessions.startSession(adminId, storylineId);
    expect(await playToPause(second.id, 3)).toBeNull();
  });
});

describe('the reply sweep', () => {
  async function due(sessionId: string, at = new Date(AFTERNOON.getTime() - MINUTE)) {
    await db
      .update(storylineSessions)
      .set({ replyDueAt: at, replyDueKind: 'soon' })
      .where(eq(storylineSessions.id, sessionId));
  }

  it('writes the reply once it is due, announces it once, and clears it', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    await due(session.id);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      due: 1,
      written: 1,
      notified: 1,
    });
    expect(apns.sendPush).toHaveBeenCalledOnce();
    const message = apns.sendPush.mock.calls[0][1];
    expect(message.title).toMatch(/new texts? in your story\.|waiting on your choice/);
    expect(JSON.stringify(message)).not.toContain('Maya');

    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
    const sends = await db
      .select()
      .from(pushSends)
      .where(and(eq(pushSends.userId, adminId), eq(pushSends.kind, 'reply_arrived')));
    expect(sends).toHaveLength(1);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({ due: 0 });
    expect(apns.sendPush).toHaveBeenCalledOnce();
  });

  it('with a beat written during the wait open, leaves the reply for after the answer, without a push', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    await advanceSession(adminId, session.id, { generator: fake, pauses: true });
    await due(session.id);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      due: 1,
      written: 0,
      waiting: 1,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
    expect((await sessionRow(session.id)).replyDueAt).not.toBeNull();
  });

  it('sets aside an open beat the reader has been away from, and writes the reply in its place', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    const during = await advanceSession(adminId, session.id, { generator: fake, pauses: true });
    await due(session.id);
    const away = new Date(AFTERNOON.getTime() - 15 * MINUTE);
    await db.update(storyTurns).set({ createdAt: away }).where(eq(storyTurns.id, during.id));
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: away })
      .where(eq(storylineSessions.id, session.id));
    // A story-for-two crossing delivered on the beat about to be set aside.
    const [duet] = await db
      .insert(duets)
      .values({
        premise: 'Two sides.',
        sideAPartnerIndex: 0,
        sideBPartnerIndex: 0,
        sideAName: 'Sam',
        sideBName: 'Blossom',
      })
      .returning({ id: duets.id });
    const [crossing] = await db
      .insert(duetCrossings)
      .values({
        duetId: duet.id,
        toUserId: adminId,
        fromSide: 'a',
        title: 'Sam called',
        description: 'Sam called about the party.',
        status: 'delivered',
        deliveredTurnId: during.id,
      })
      .returning({ id: duetCrossings.id });

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      due: 1,
      written: 1,
      setAside: 1,
      notified: 1,
    });

    // The crossing it carried was never seen: queued again for a later beat.
    const [requeued] = await db
      .select()
      .from(duetCrossings)
      .where(eq(duetCrossings.id, crossing.id));
    expect(requeued.status).toBe('queued');
    expect(requeued.deliveredTurnId).toBeNull();
    await db.delete(duets).where(eq(duets.id, duet.id));

    // The row stays, marked; the reply is the open turn; it's out of the story told.
    const [aside] = await db.select().from(storyTurns).where(eq(storyTurns.id, during.id));
    expect(aside.setAsideAt).not.toBeNull();
    const open = await sessionReader.getOpenTurn(db, session.id);
    expect(open?.id).not.toBe(during.id);
    expect(open?.turnOrder).toBeGreaterThan(during.turnOrder);
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
    const told = await assembleSessionContext(adminId, session.id);
    expect(told.turns.map((t) => t.turnOrder)).not.toContain(during.turnOrder);
    expect(told.turns).toHaveLength(PAUSE_MIN_BEATS + 2);
    const history = await sessionReader.listAnsweredTurns(db, session.id);
    expect(history.map((t) => t.id)).not.toContain(during.id);
    await expect(commitChoice(adminId, during.id, during.choices[0].id)).rejects.toBeInstanceOf(
      ConflictError
    );
  });

  /** A pause, a beat written during the wait left open since `at`, and the reply due. */
  async function openDuringWait(at: Date) {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    const during = await advanceSession(adminId, session.id, { generator: fake, pauses: true });
    await due(session.id);
    await db.update(storyTurns).set({ createdAt: at }).where(eq(storyTurns.id, during.id));
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: at })
      .where(eq(storylineSessions.id, session.id));
    return { session, during };
  }

  it('never sets aside a beat the reader read in the last 10 minutes', async () => {
    const { session, during } = await openDuringWait(new Date(AFTERNOON.getTime() - 60 * MINUTE));
    await db
      .update(storylineSessions)
      .set({ lastSeenAt: new Date(AFTERNOON.getTime() - 2 * MINUTE) })
      .where(eq(storylineSessions.id, session.id));

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      written: 0,
      waiting: 1,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
    expect((await sessionReader.getOpenTurn(db, session.id))?.id).toBe(during.id);
  });

  it('rolls back a set-aside whose beat the reader answered meanwhile', async () => {
    const { session, during } = await openDuringWait(new Date(AFTERNOON.getTime() - 60 * MINUTE));
    await commitChoice(adminId, during.id, during.choices[0].id);

    await expect(
      advanceSession(adminId, session.id, { generator: fake, dueReply: true, setAside: during.id })
    ).rejects.toBeInstanceOf(SetAsideLostError);
    const [row] = await db.select().from(storyTurns).where(eq(storyTurns.id, during.id));
    expect(row.setAsideAt).toBeNull();
    expect(await sessionReader.getOpenTurn(db, session.id)).toBeNull();
    // Still owed: the reader's own request writes it, after their answer.
    expect((await sessionRow(session.id)).replyDueAt).not.toBeNull();
    await advanceSession(adminId, session.id, { generator: fake });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  it('with the switch turned off, keeps a reply owed past an open beat, for the next answer', async () => {
    const { session, during } = await openDuringWait(new Date(AFTERNOON.getTime() - 60 * MINUTE));
    env.PAUSE_STORY_GOES_ON = 'off';

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      written: 0,
      waiting: 1,
    });
    expect((await sessionRow(session.id)).replyDueAt).not.toBeNull();

    await commitChoice(adminId, during.id, during.choices[0].id);
    await advanceSession(adminId, session.id, { generator: fake });
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
  });

  /**
   * An evening reader: twelve beats answered at 20:00, 21:00 and 22:00 in New
   * York over the days before `before`, in a story set aside (never the one
   * told, nor open). Their play window starts at 20:00.
   */
  async function playsInTheEvening(before: Date, hours = [20, 21, 22]) {
    const old = await sessions.startSession(adminId, storylineId);
    let order = 1;
    for (let day = 1; day <= 4; day += 1) {
      for (const hour of hours) {
        // `before` is 04:00 EST (09:00 UTC): back `day` days, at `hour` local.
        const answered = new Date(
          before.getTime() - day * 24 * 60 * MINUTE + (hour - 4) * 60 * MINUTE
        );
        const at = new Date(answered.getTime() - 24 * 60 * MINUTE);
        await db.insert(storyTurns).values({
          sessionId: old.id,
          turnOrder: order,
          narrativeContent: 'Earlier.',
          createdAt: at,
          respondedAt: answered,
          setAsideAt: at,
        });
        order += 1;
      }
    }
  }

  const held = async (sessionId: string) =>
    db
      .select({ id: storyTurns.id, until: storyTurns.pushHeldUntil })
      .from(storyTurns)
      .where(and(eq(storyTurns.sessionId, sessionId), isNotNull(storyTurns.pushHeldUntil)));

  it('writes a reply due at 04:00 then, and holds its notification for the reader’s evening, not 09:00', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    // 04:00 in New York.
    const night = new Date('2026-11-26T09:00:00Z');
    await playsInTheEvening(night);
    await due(session.id, new Date(night.getTime() - MINUTE));

    expect(await sweepReplies({ generator: fake, now: night })).toMatchObject({
      due: 1,
      written: 1,
      held: 1,
      notified: 0,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
    // The story kept its time: the reply is written and open.
    expect((await sessionRow(session.id)).replyDueAt).toBeNull();
    const reply = await sessionReader.getOpenTurn(db, session.id);
    const [waiting] = await held(session.id);
    expect(waiting.id).toBe(reply?.id);
    // 20:20–20:30 in New York.
    expect(waiting.until!.getTime()).toBeGreaterThanOrEqual(Date.parse('2026-11-27T01:20:00Z'));
    expect(waiting.until!.getTime()).toBeLessThan(Date.parse('2026-11-27T01:30:00Z'));

    // 09:10: nothing yet.
    await sweepReplies({ generator: fake, now: new Date('2026-11-26T14:10:00Z') });
    expect(apns.sendPush).not.toHaveBeenCalled();

    // 20:35, in their window: sent, once.
    const evening = new Date('2026-11-27T01:35:00Z');
    expect(await sweepReplies({ generator: fake, now: evening })).toMatchObject({ heldSent: 1 });
    expect(apns.sendPush).toHaveBeenCalledOnce();
    expect(apns.sendPush.mock.calls[0][1].title).toMatch(
      /new texts? in your story\.|waiting on your choice/
    );
    expect(await held(session.id)).toEqual([]);
    expect(await sweepReplies({ generator: fake, now: evening })).toMatchObject({ heldSent: 0 });
    expect(apns.sendPush).toHaveBeenCalledOnce();
    const sends = await db
      .select()
      .from(pushSends)
      .where(and(eq(pushSends.userId, adminId), eq(pushSends.anchorTurnId, reply!.id)));
    expect(sends).toMatchObject([{ kind: 'reply_arrived' }]);
  });

  it('sends no held notification to a reader who opened the story after the reply landed', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    const night = new Date('2026-11-26T09:00:00Z');
    await playsInTheEvening(night);
    await due(session.id, new Date(night.getTime() - MINUTE));
    expect(await sweepReplies({ generator: fake, now: night })).toMatchObject({ held: 1 });

    // They looked at it (`GET /sessions/{id}`), after it was written.
    await db
      .update(storylineSessions)
      .set({ lastSeenAt: new Date(Date.now() + MINUTE) })
      .where(eq(storylineSessions.id, session.id));

    const evening = new Date('2026-11-27T01:35:00Z');
    expect(await sweepReplies({ generator: fake, now: evening })).toMatchObject({
      heldSent: 0,
      heldSkipped: 1,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
    expect(await held(session.id)).toEqual([]);
  });

  it('catches a night owl’s held notification on a 5-minute sweep, before midnight', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    // Plays 01:00–04:00: the window opens at 23:00 the evening before.
    await playsInTheEvening(new Date('2026-11-26T09:00:00Z'), [1, 2, 3]);
    await due(session.id);
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({ held: 1 });
    const [waiting] = await held(session.id);
    // 23:20–23:30 in New York on the 25th.
    expect(waiting.until!.getTime()).toBeGreaterThanOrEqual(Date.parse('2026-11-26T04:20:00Z'));
    expect(waiting.until!.getTime()).toBeLessThan(Date.parse('2026-11-26T04:30:00Z'));

    // Every five minutes from 22:00 to 01:00: sent once, before midnight.
    const sentAt: Date[] = [];
    for (
      let at = Date.parse('2026-11-26T03:00:00Z');
      at <= Date.parse('2026-11-26T06:00:00Z');
      at += 5 * MINUTE
    ) {
      const { heldSent } = await sweepReplies({ generator: fake, now: new Date(at) });
      if (heldSent) sentAt.push(new Date(at));
    }
    expect(sentAt).toHaveLength(1);
    expect(sentAt[0].getTime()).toBeLessThan(Date.parse('2026-11-26T05:00:00Z'));
    expect(apns.sendPush).toHaveBeenCalledOnce();
  });

  it('tries a held notification that didn’t arrive once more on the next run, then not again', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    const night = new Date('2026-11-26T09:00:00Z');
    await playsInTheEvening(night);
    await due(session.id, new Date(night.getTime() - MINUTE));
    await sweepReplies({ generator: fake, now: night });

    const evening = new Date('2026-11-27T01:35:00Z');
    apns.sendPush.mockResolvedValue({ kind: 'failed', reason: 'InternalServerError' });
    expect(await sweepReplies({ generator: fake, now: evening })).toMatchObject({
      heldFailed: 1,
      heldSkipped: 0,
    });
    expect(await held(session.id)).toHaveLength(1);
    const later = new Date(evening.getTime() + 5 * MINUTE);
    expect(await sweepReplies({ generator: fake, now: later })).toMatchObject({ heldFailed: 1 });
    // Twice, and no more.
    expect(await held(session.id)).toEqual([]);
    expect(await sweepReplies({ generator: fake, now: later })).toMatchObject({ heldFailed: 0 });
    expect(apns.sendPush).toHaveBeenCalledTimes(2);

    // A retry that arrives is sent as usual.
    apns.sendPush.mockReset();
    apns.sendPush.mockResolvedValue({ kind: 'delivered' });
  });

  it('counts a read just before the reply landed as being back (markSeen writes once a minute)', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    const night = new Date('2026-11-26T09:00:00Z');
    await playsInTheEvening(night);
    await due(session.id, new Date(night.getTime() - MINUTE));
    await sweepReplies({ generator: fake, now: night });
    const [{ id }] = await held(session.id);
    const [reply] = await db.select().from(storyTurns).where(eq(storyTurns.id, id));
    // Their last stamp, 30 seconds before it was written: a later read within
    // the minute wouldn't have moved it.
    await db
      .update(storylineSessions)
      .set({ lastSeenAt: new Date(reply.createdAt.getTime() - 30_000) })
      .where(eq(storylineSessions.id, session.id));

    expect(
      await sweepReplies({ generator: fake, now: new Date('2026-11-27T01:35:00Z') })
    ).toMatchObject({ heldSkipped: 1, heldSent: 0 });
    expect(apns.sendPush).not.toHaveBeenCalled();
  });

  it('sends a reply’s notification at once inside the reader’s window', async () => {
    const session = await sessions.startSession(adminId, storylineId);
    await playToPause(session.id);
    // 20:40 in New York, the evening of the 26th.
    const evening = new Date('2026-11-27T01:40:00Z');
    await playsInTheEvening(new Date('2026-11-26T09:00:00Z'));
    await due(session.id, new Date(evening.getTime() - MINUTE));

    expect(await sweepReplies({ generator: fake, now: evening })).toMatchObject({
      written: 1,
      notified: 1,
      held: 0,
    });
    expect(apns.sendPush).toHaveBeenCalledOnce();
  });

  it('waits for battery, and writes nothing meanwhile', async () => {
    const session = await sessions.startSession(playerId, playerStorylineId);
    // A full day's battery already spent: twenty answered beats in the last day.
    for (let order = 1; order <= 20; order += 1) {
      const [{ id }] = await db
        .insert(storyTurns)
        .values({ sessionId: session.id, turnOrder: order, narrativeContent: 'x' })
        .returning({ id: storyTurns.id });
      const [choice] = await db
        .insert(turnChoices)
        .values({ turnId: id, label: 'x', orderIndex: 0 })
        .returning({ id: turnChoices.id });
      await db.update(storyTurns).set({ selectedChoiceId: choice.id }).where(eq(storyTurns.id, id));
    }
    await due(session.id);

    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({
      due: 1,
      noBattery: 1,
      written: 0,
    });
    expect(apns.sendPush).not.toHaveBeenCalled();
  });
});

describe('a reply in the app the conversation was in', () => {
  type Generator = import('@/lib/ai').Generator;
  type Beat = {
    surfaceKind: string;
    notifications: unknown[];
    clockTime: string | null;
    replyLater: string;
    choices: Array<{ act?: string }>;
  };

  /** Maya's character in the admin's story: the one who goes quiet. */
  async function maya(): Promise<string> {
    const [row] = await db
      .select({ id: characters.id })
      .from(characters)
      .innerJoin(personRows, eq(personRows.id, characters.personId))
      .where(and(eq(characters.storylineId, storylineId), eq(personRows.name, 'Maya')))
      .limit(1);
    return row.id;
  }

  /**
   * The fake, with the beat that pauses always Maya writing in this app, so a
   * test chooses which conversation goes quiet. Every other beat is the fake's.
   */
  async function pausingIn(channel: 'texts' | 'dms'): Promise<Generator> {
    const handle = shortId(await maya());
    const run: Generator['run'] = async (spec, vars, opts) => {
      const result = await fake.run(spec, vars, opts);
      if (!(vars as { pausesAllowed?: boolean }).pausesAllowed) return result;
      const beat = result.value as unknown as Beat;
      beat.surfaceKind = channel === 'dms' ? 'dm_messages' : 'imessage_notifications';
      beat.clockTime = '1:47';
      beat.notifications = [{ senderCharacterId: handle, text: 'brb, tell you later' }];
      // Always a pause, whatever the fake wrote: its seed comes from the
      // story's random ids, and on some runs it makes this beat an invite,
      // which never pauses (replyLater none), so the test never got one.
      beat.replyLater = 'soon';
      beat.choices = beat.choices.map((choice) => ({ ...choice, act: 'none' }));
      return result;
    };
    return { ...fake, run } as Generator;
  }

  /** Plays to the pause on this app, as from an app that shows DMs; the paused beat's surface type. */
  async function pauseOn(channel: 'texts' | 'dms'): Promise<{ sessionId: string; type: string }> {
    const generator = await pausingIn(channel);
    const session = await sessions.startSession(adminId, storylineId);
    for (let i = 0; i < PAUSE_MIN_BEATS + 2; i += 1) {
      const turn = await advanceSession(adminId, session.id, {
        generator,
        pauses: true,
        phoneApps: true,
      });
      await commitChoice(adminId, turn.id, turn.choices[0].id);
      const [row] = await db
        .select({ replyLater: storyTurns.replyLater })
        .from(storyTurns)
        .where(eq(storyTurns.id, turn.id));
      if (row.replyLater) {
        await db
          .update(storylineSessions)
          .set({ replyDueAt: new Date(AFTERNOON.getTime() - MINUTE), replyDueKind: 'soon' })
          .where(eq(storylineSessions.id, session.id));
        return { sessionId: session.id, type: turn.surfaces[0]?.type ?? 'none' };
      }
    }
    throw new Error('never paused');
  }

  /** The reply the sweep wrote: its surface type and sender's name. */
  async function sweptReply(sessionId: string) {
    expect(await sweepReplies({ generator: fake, now: AFTERNOON })).toMatchObject({ written: 1 });
    const open = await sessions.getOpenTurn(adminId, sessionId);
    return open!.surfaces[0];
  }

  const senderName = (surface: { type: string } | undefined) =>
    surface?.type === 'dm_messages'
      ? (surface as unknown as { sender: { name: string } }).sender.name
      : (surface as unknown as { notifications: Array<{ sender: { name: string } }> })
          .notifications[0].sender.name;

  beforeEach(() => {
    env.PHONE_APPS = 'admins';
  });

  it('pauses a beat of DMs, and its reply comes in DMs from the same sender', async () => {
    const { sessionId, type } = await pauseOn('dms');
    expect(type).toBe('dm_messages');

    const reply = await sweptReply(sessionId);
    expect(reply?.type).toBe('dm_messages');
    expect(senderName(reply)).toBe('Maya');
    expect(apns.sendPush).toHaveBeenCalledOnce();
    expect(apns.sendPush.mock.calls[0][1].title).toMatch(/^\d+ new messages? in your story\.$/);
  });

  it('keeps the reply in DMs, from them, when the model strays', async () => {
    const { sessionId } = await pauseOn('dms');
    const handle = shortId(await maya());
    let calls = 0;
    // First a plain beat (asked again), then Maya's messages, but as texts.
    const stray: Generator['run'] = async (spec, vars, opts) => {
      const result = await fake.run(spec, vars, opts);
      if (!(vars as { reply?: unknown }).reply) return result;
      calls += 1;
      const beat = result.value as unknown as Beat;
      if (calls === 1) {
        beat.surfaceKind = 'none';
        beat.notifications = [];
        beat.clockTime = null;
      } else {
        beat.surfaceKind = 'imessage_notifications';
        beat.notifications = [{ senderCharacterId: handle, text: 'ok i’m back' }];
        beat.clockTime = '9:12';
      }
      return result;
    };
    expect(
      await sweepReplies({ generator: { ...fake, run: stray } as Generator, now: AFTERNOON })
    ).toMatchObject({ written: 1 });
    expect(calls).toBe(2);
    const reply = (await sessions.getOpenTurn(adminId, sessionId))!.surfaces[0];
    expect(reply?.type).toBe('dm_messages');
    expect(senderName(reply)).toBe('Maya');
  });

  /**
   * The reply's beat, streamed, with the model's attempts written by `attempt`
   * (1, 2, …) whenever a reply is owed: every event in order, and the turn.
   */
  async function streamedReply(attempt: (n: number, beat: Beat & { headline: string }) => void) {
    const { sessionId } = await pauseOn('texts');
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() - MINUTE) })
      .where(eq(storylineSessions.id, sessionId));
    let calls = 0;
    const run: Generator['run'] = async (spec, vars, opts) => {
      const result = await fake.run(spec, vars, opts);
      if (!(vars as { reply?: unknown }).reply) return result;
      calls += 1;
      attempt(calls, result.value as unknown as Beat & { headline: string });
      return result;
    };
    const events: Array<{ event: 'draft'; headline: string | null } | { event: 'restart' }> = [];
    const turn = await advanceSession(adminId, sessionId, {
      generator: { ...fake, run } as Generator,
      phoneApps: true,
      onDraft: (draft) => events.push({ event: 'draft', headline: draft.headline }),
      onRestart: () => events.push({ event: 'restart' }),
    });
    return { turn, events, calls };
  }

  /** What the reader is left with: the drafts since the last `restart`. */
  const sinceRestart = <T extends { event: string }>(events: T[]) =>
    events.slice(events.findLastIndex((e) => e.event === 'restart') + 1);

  const plain = (beat: Beat & { headline: string }, headline: string) => {
    beat.headline = headline;
    beat.surfaceKind = 'none';
    beat.notifications = [];
    beat.clockTime = null;
  };

  it('streamed, keeps the first try when the second isn’t theirs either, and says so before done', async () => {
    // Neither is Maya's: asked again, the second is rejected and the first kept.
    const { turn, events, calls } = await streamedReply((n, beat) =>
      plain(beat, n === 1 ? 'The first try.' : 'The second try.')
    );

    expect(calls).toBe(2);
    expect(turn.headline).toBe('The first try.');
    // Two restarts: the second try starting, then the first try coming back.
    expect(events.filter((e) => e.event === 'restart')).toHaveLength(2);
    const left = sinceRestart(events);
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((e) => e.event === 'draft' && e.headline === 'The first try.')).toBe(true);
  });

  it('streamed, keeps the second try when it is theirs, with one restart', async () => {
    const handle = shortId(await maya());
    const { turn, events, calls } = await streamedReply((n, beat) => {
      if (n === 1) return plain(beat, 'The first try.');
      beat.headline = 'Maya, back.';
      beat.surfaceKind = 'imessage_notifications';
      beat.notifications = [{ senderCharacterId: handle, text: 'ok i’m back' }];
      beat.clockTime = '9:12';
    });

    expect(calls).toBe(2);
    expect(turn.headline).toBe('Maya, back.');
    expect(events.filter((e) => e.event === 'restart')).toHaveLength(1);
    const left = sinceRestart(events);
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((e) => e.event === 'draft' && e.headline === 'Maya, back.')).toBe(true);
  });

  it('answers a beat of texts with texts', async () => {
    const { sessionId, type } = await pauseOn('texts');
    expect(type).toBe('imessage_notifications');

    const reply = await sweptReply(sessionId);
    expect(reply?.type).toBe('imessage_notifications');
    expect(senderName(reply)).toBe('Maya');
    expect(apns.sendPush.mock.calls[0][1].title).toMatch(/new texts? in your story\./);
  });

  it('answers in texts an app that asks for the reply and can’t show DMs', async () => {
    const { sessionId } = await pauseOn('dms');

    // Due, and asked for by an older build before the sweep got to it.
    await db
      .update(storylineSessions)
      .set({ replyDueAt: new Date(Date.now() - MINUTE) })
      .where(eq(storylineSessions.id, sessionId));
    const reply = await advanceSession(adminId, sessionId, { generator: fake, phoneApps: false });
    expect(reply.surfaces[0]?.type).toBe('imessage_notifications');
    expect(senderName(reply.surfaces[0])).toBe('Maya');
  });

  it('answers in texts once the switch is off', async () => {
    const { sessionId } = await pauseOn('dms');
    env.PHONE_APPS = 'off';

    const reply = await sweptReply(sessionId);
    expect(reply?.type).toBe('imessage_notifications');
    expect(senderName(reply)).toBe('Maya');
    expect(apns.sendPush.mock.calls[0][1].title).toMatch(/new texts? in your story\./);
  });
});
