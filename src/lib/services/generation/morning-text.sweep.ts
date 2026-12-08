import { and, desc, eq, gte, inArray, isNull, max, min } from 'drizzle-orm';
import { db } from '@/index';
import { storylineSessions, storyTurns, users } from '@/db/schema/tables';
import { failureFields } from '@/lib/ai/failure';
import { track } from '@/lib/analytics/analytics';
import { withIosClient } from '@/lib/analytics/client-context';
import { ownStoryWaitsAtBreak } from '../pool/next.service';
import { setMorningText } from '../sessions/sessions.writer';
import { assembleStorylineContext } from './context.reader';
import {
  dayOfPlay,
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
 * shelf or dropped) is read; one that qualifies (`morningTextAllowed`), with
 * someone in it to send the text (`morningSenderFor`) and no own story of
 * theirs waiting at its break (`ownStoryWaitsAtBreak`), gets `reply_due_at`
 * for tomorrow at their usual hour (`dueFor`, as a `tomorrow` pause's reply:
 * 10:00–20:00 and never in quiet hours) with `reply_due_kind` `morning`.
 *
 * One player's failure is logged (ids and codes only) and counted, and never
 * stops the others or the reply sweep after it.
 */
export async function sweepMorningTexts(
  deps: { now?: Date; limit?: number } = {}
): Promise<Record<string, number>> {
  const now = deps.now ?? new Date();
  const away = new Date(now.getTime() - MORNING_TEXT_AWAY_MS);
  const result = { looked: 0, set: 0, noSender: 0, ownStory: 0, skipped: 0, failed: 0 };

  // Signed-up players whose sessions all started within their first week: a
  // cheap bound, the first-beat rule is checked exactly below.
  const newPlayers = db
    .select({ userId: storylineSessions.userId })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(eq(users.isGuest, false))
    .groupBy(storylineSessions.userId)
    .having(
      gte(min(storylineSessions.createdAt), new Date(now.getTime() - MORNING_TEXT_DAYS * DAY_MS))
    );

  // Each one's current story: their most recently active, never shelved or dropped.
  const current = await db
    .selectDistinctOn([storylineSessions.userId], {
      sessionId: storylineSessions.id,
      userId: storylineSessions.userId,
      storylineId: storylineSessions.storylineId,
      playheadOrder: storylineSessions.playheadOrder,
      endedAt: storylineSessions.endedAt,
      replyDueAt: storylineSessions.replyDueAt,
      lastActiveAt: storylineSessions.lastActiveAt,
      lastSeenAt: storylineSessions.lastSeenAt,
    })
    .from(storylineSessions)
    .where(
      and(
        inArray(storylineSessions.userId, newPlayers),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(storylineSessions.userId, desc(storylineSessions.lastActiveAt));

  const candidates = current
    .filter(
      (s) =>
        s.endedAt === null &&
        s.replyDueAt === null &&
        s.lastActiveAt.getTime() <= away.getTime() &&
        (s.lastSeenAt === null || s.lastSeenAt.getTime() <= away.getTime())
    )
    .slice(0, deps.limit ?? LIMIT);

  for (const candidate of candidates) {
    result.looked += 1;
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
  const [[latest], [first], [morning], timeZone] = await Promise.all([
    db
      .select({ createdAt: storyTurns.createdAt, selectedChoiceId: storyTurns.selectedChoiceId })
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
      .select({ at: max(storylineSessions.morningTextAt) })
      .from(storylineSessions)
      .where(eq(storylineSessions.userId, s.userId)),
    timeZoneOf(db, s.userId),
  ]);
  const firstAt = first?.at ? new Date(first.at) : null;
  const lastActivity = Math.max(
    s.lastActiveAt.getTime(),
    s.lastSeenAt?.getTime() ?? 0,
    latest?.createdAt.getTime() ?? 0
  );
  const allowed = morningTextAllowed({
    isGuest: false,
    storyOpen: true,
    replyOwed: false,
    latestAnswered: latest !== undefined && latest.selectedChoiceId !== null,
    lastActivityAt: new Date(lastActivity),
    sinceFirstBeatMs: firstAt ? now.getTime() - firstAt.getTime() : null,
    lastMorningAt: morning?.at ? new Date(morning.at) : null,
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
  const sender = await morningSenderFor(db, s.sessionId, visible);
  if (!sender) return 'noSender';

  const dueAt = await dueFor(db, s.userId, 'tomorrow', now);
  if (!(await setMorningText(db, s.sessionId, dueAt, now))) return 'skipped';

  await withIosClient(() =>
    track(s.userId, {
      name: 'morning_text_set',
      properties: {
        source: sender.source,
        day: dayOfPlay(now.getTime() - firstAt.getTime()),
      },
    })
  );
  return 'set';
}
