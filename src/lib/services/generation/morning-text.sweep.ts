import { and, count, desc, eq, gte, inArray, isNotNull, isNull, max, min, sql } from 'drizzle-orm';
import { db } from '@/index';
import { pushSends, storylineSessions, storyTurns, users } from '@/db/schema/tables';
import { failureFields } from '@/lib/ai/failure';
import { track } from '@/lib/analytics/analytics';
import { withIosClient } from '@/lib/analytics/client-context';
import { ownStoryWaitsAtBreak } from '../pool/next.service';
import { setMorningText } from '../sessions/sessions.writer';
import { energyFor } from '../sessions/energy.service';
import { assembleStorylineContext } from './context.reader';
import {
  dayOfPlay,
  morningDueAt,
  morningSenderFor,
  morningTextAllowed,
  MORNING_TEXT_AWAY_MS,
  MORNING_TEXT_DAYS,
} from './morning-text';
import { dueFor, timeZoneOf } from './pauses';
import { contextAsOf } from './playhead';

/** At most this many players looked at a run. */
const LIMIT = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Sets morning texts for new players who have left (morning-text.ts). Run
 * with the reply sweep, every five minutes, before it.
 *
 * Each player's current story (their most recently active one, never on the
 * shelf or dropped) is read, between beats or with a beat left open; one that qualifies (`morningTextAllowed`), with
 * someone in it to send the text (`morningSenderFor`) and no own story of
 * theirs waiting at its break (`ownStoryWaitsAtBreak`), gets `reply_due_at`
 * for tomorrow when they usually play (`dueFor`, as a `tomorrow` pause's
 * reply: where their play window opens, or without one their usual hour,
 * 10:00–20:00; with no battery, no sooner than
 * their next point back, `morningDueAt`) with `reply_due_kind` `morning`.
 * The batch is the most recently away first, the cheap rules applied in SQL,
 * so players who can't qualify don't take its places.
 *
 * One player's failure is logged (ids and codes only) and counted, and never
 * stops the others or the reply sweep after it.
 */
export async function sweepMorningTexts(
  deps: { now?: Date; limit?: number } = {}
): Promise<Record<string, number>> {
  const now = deps.now ?? new Date();
  const away = new Date(now.getTime() - MORNING_TEXT_AWAY_MS);
  const weekAgo = new Date(now.getTime() - MORNING_TEXT_DAYS * DAY_MS);
  const result = { looked: 0, set: 0, noSender: 0, ownStory: 0, skipped: 0, failed: 0 };

  // Signed-up players whose sessions all started within their first week: a
  // cheap bound, the first-beat rule is checked exactly below.
  const newPlayers = db
    .select({ userId: storylineSessions.userId })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(eq(users.isGuest, false))
    .groupBy(storylineSessions.userId)
    .having(gte(min(storylineSessions.createdAt), weekAgo));

  // Each one's current story: their most recently active, never shelved or dropped.
  const current = db
    .selectDistinctOn([storylineSessions.userId], {
      sessionId: sql<string>`${storylineSessions.id}`.as('session_id'),
      userId: sql<string>`${storylineSessions.userId}`.as('user_id'),
      storylineId: sql<string>`${storylineSessions.storylineId}`.as('storyline_id'),
      playheadOrder: sql<number>`${storylineSessions.playheadOrder}`.as('playhead_order'),
      endedAt: sql<Date | null>`${storylineSessions.endedAt}`.as('ended_at'),
      replyDueAt: sql<Date | null>`${storylineSessions.replyDueAt}`.as('reply_due_at'),
      lastActiveAt: sql<Date>`${storylineSessions.lastActiveAt}`.as('last_active_at'),
      lastSeenAt: sql<Date | null>`${storylineSessions.lastSeenAt}`.as('last_seen_at'),
    })
    .from(storylineSessions)
    .where(
      and(
        inArray(storylineSessions.userId, newPlayers),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(storylineSessions.userId, desc(storylineSessions.lastActiveAt))
    .as('current_story');

  // The cheap rule-outs here, so the batch is players who may qualify, the
  // most recently away first: nothing owed, away 45 minutes, a beat played
  // (answered, or left open), no beat older than their first week, and no morning text
  // still to land (one already due later than now would land on or after
  // the day the next one could). The exact rules follow (`consider`).
  const rows = await db
    .select({
      sessionId: current.sessionId,
      userId: current.userId,
      storylineId: current.storylineId,
      playheadOrder: current.playheadOrder,
      lastActiveAt: current.lastActiveAt,
      lastSeenAt: current.lastSeenAt,
    })
    .from(current)
    .where(
      and(
        sql`${current.endedAt} is null`,
        sql`${current.replyDueAt} is null`,
        sql`${current.lastActiveAt} <= ${away}`,
        sql`(${current.lastSeenAt} is null or ${current.lastSeenAt} <= ${away})`,
        sql`exists (select 1 from ${storyTurns} where ${storyTurns.sessionId} = ${current.sessionId} and ${storyTurns.setAsideAt} is null)`,
        sql`not exists (select 1 from ${storyTurns} t join ${storylineSessions} mine on mine.id = t.session_id where mine.user_id = ${current.userId} and t.created_at < ${weekAgo})`,
        sql`not exists (select 1 from ${storylineSessions} mine where mine.user_id = ${current.userId} and mine.morning_text_due_at > ${now})`
      )
    )
    .orderBy(sql`${current.lastActiveAt} desc`)
    .limit(deps.limit ?? LIMIT);

  for (const row of rows) {
    result.looked += 1;
    const candidate = {
      ...row,
      lastActiveAt: new Date(row.lastActiveAt),
      lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt) : null,
    };
    try {
      const outcome = await consider(candidate, now);
      result[outcome] += 1;
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: 'morning_text_failed',
          sessionId: candidate.sessionId,
          ...failureFields(error),
        })
      );
      result.failed += 1;
    }
  }
  return result;
}

async function consider(
  s: {
    sessionId: string;
    userId: string;
    storylineId: string;
    playheadOrder: number;
    lastActiveAt: Date;
    lastSeenAt: Date | null;
  },
  now: Date
): Promise<'set' | 'noSender' | 'ownStory' | 'skipped'> {
  const [[latest], [first], [morning], timeZone, usual, energy] = await Promise.all([
    db
      .select({
        id: storyTurns.id,
        createdAt: storyTurns.createdAt,
        selectedChoiceId: storyTurns.selectedChoiceId,
      })
      .from(storyTurns)
      .where(and(eq(storyTurns.sessionId, s.sessionId), isNull(storyTurns.setAsideAt)))
      .orderBy(desc(storyTurns.turnOrder))
      .limit(1),
    // Their first beat on any story, guest beats claimed with the account included.
    db
      .select({ at: min(storyTurns.createdAt) })
      .from(storyTurns)
      .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
      .where(eq(storylineSessions.userId, s.userId)),
    db
      .select({ at: max(storylineSessions.morningTextDueAt) })
      .from(storylineSessions)
      .where(eq(storylineSessions.userId, s.userId)),
    timeZoneOf(db, s.userId),
    dueFor(db, s.userId, 'tomorrow', now),
    energyFor(s.userId),
  ]);
  const firstAt = first?.at ? new Date(first.at) : null;
  // Out of battery: no sooner than their next point back, so the app has
  // something lit to open when it lands.
  const dueAt = morningDueAt(usual, energy);
  const lastActivity = Math.max(
    s.lastActiveAt.getTime(),
    s.lastSeenAt?.getTime() ?? 0,
    latest?.createdAt.getTime() ?? 0
  );
  // Left open: the app writes the next beat as soon as a choice is answered,
  // so this is how most players leave. Set aside for the text when it's due.
  const openTurnId = latest && latest.selectedChoiceId === null ? latest.id : null;
  const [[answered], [announced], [held]] = openTurnId
    ? await Promise.all([
        db
          .select({ n: count() })
          .from(storyTurns)
          .where(
            and(
              eq(storyTurns.sessionId, s.sessionId),
              isNull(storyTurns.setAsideAt),
              isNotNull(storyTurns.selectedChoiceId)
            )
          ),
        // Written and announced by the reply sweep: a reply waiting to be read.
        db
          .select({ id: pushSends.id })
          .from(pushSends)
          .where(and(eq(pushSends.kind, 'reply_arrived'), eq(pushSends.anchorTurnId, openTurnId)))
          .limit(1),
        // Or written, with its notification held for their window (reply.sweep.ts).
        db
          .select({ id: storyTurns.id })
          .from(storyTurns)
          .where(and(eq(storyTurns.id, openTurnId), isNotNull(storyTurns.pushHeldUntil)))
          .limit(1),
      ])
    : [[{ n: 1 }], [], []];
  const allowed = morningTextAllowed({
    isGuest: false,
    storyOpen: true,
    replyOwed: false,
    latestBeat: latest ? (openTurnId ? 'open' : 'answered') : null,
    answeredBeats: answered?.n ?? 0,
    openBeatFromSweep: announced !== undefined || held !== undefined,
    lastActivityAt: new Date(lastActivity),
    sinceFirstBeatMs: firstAt ? now.getTime() - firstAt.getTime() : null,
    lastMorningDueAt: morning?.at ? new Date(morning.at) : null,
    dueAt,
    timeZone,
    now,
  });
  if (!allowed || !firstAt) return 'skipped';

  // Their own story waits at this break: the break is theirs to take.
  if (await ownStoryWaitsAtBreak(s.userId, s.sessionId)) return 'ownStory';

  const visible = contextAsOf(
    await assembleStorylineContext(s.userId, s.storylineId),
    s.playheadOrder
  );
  const sender = await morningSenderFor(db, s.sessionId, visible, s.storylineId);
  if (!sender) return 'noSender';

  const set = await db.transaction((tx) => setMorningText(tx, s.sessionId, dueAt, openTurnId));
  if (!set) return 'skipped';

  await withIosClient(() =>
    track(s.userId, {
      name: 'morning_text_set',
      properties: {
        source: sender.source,
        day: dayOfPlay(now.getTime() - firstAt.getTime()),
        open_beat: openTurnId !== null,
      },
    })
  );
  return 'set';
}
