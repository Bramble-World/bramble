import { and, count, desc, eq, isNotNull, isNull, max, min, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  persons,
  storylineSessions,
  storyTurns,
  turnChoices,
  turnSurfaces,
  users,
} from '@/db/schema/tables';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import { IMESSAGE_TYPE } from '@/lib/surfaces/imessage.surface';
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
  morningTextAllowed,
  MORNING_TEXT_AWAY_MS,
  MORNING_TEXT_DAYS,
} from './morning-text';
import { dueFor, timeZoneOf } from './pauses';
import { contextAsOf } from './playhead';
import { mayReplaceBeat, REACH_OUT_DAYS, reachOutDay, reachOutSenderFor } from './reach-out';

/** At most this many players looked at a run. */
const LIMIT = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Sets the texts players who have left will get from someone in their life:
 * a new player's morning text (morning-text.ts) and everyone's reach-outs
 * (reach-out.ts), one path. Run with the reply sweep, every five minutes,
 * before it.
 *
 * Each signed-up player's current story (their most recently active one,
 * never on the shelf or dropped) is read, between beats or with a beat left
 * open; one that qualifies (`morningTextAllowed`: away 45 minutes, on day 1,
 * 3 or 7 away, `reachOutDay`), with someone to send the text
 * (`reachOutSenderFor`) and no own story of theirs waiting at its break
 * (`ownStoryWaitsAtBreak`), gets `reply_due_at` for tomorrow when they
 * usually play (`dueFor`, as a `tomorrow` pause's reply: where their play
 * window opens, or without one their usual hour, 10:00–20:00; with no
 * battery, no sooner than their next point back, `morningDueAt`) with
 * `reply_due_kind` `morning`. The batch is the most recently away first, the
 * cheap rules applied in SQL, so players who can't qualify don't take its
 * places.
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
  // Past the last reach-out's day nobody is looked at: a day's slack for the
  // local day it lands on.
  const gone = new Date(now.getTime() - (REACH_OUT_DAYS[REACH_OUT_DAYS.length - 1] + 1) * DAY_MS);
  const result = { looked: 0, set: 0, noSender: 0, ownStory: 0, skipped: 0, failed: 0 };

  // Each signed-up player's current story: their most recently active, never
  // shelved or dropped.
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
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(
      and(
        eq(users.isGuest, false),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(storylineSessions.userId, desc(storylineSessions.lastActiveAt))
    .as('current_story');

  // Someone who could send it, as far as SQL can tell (the exact pick is
  // `reachOutSenderFor`): a new player (no beat older than their first week:
  // anyone they've met may text first), or someone of their main cast in the
  // story, or a conversation in hand (the latest beat is texts or DMs, left
  // open or answered with a reply).
  const newPlayer = sql`not exists (select 1 from ${storyTurns} t join ${storylineSessions} mine on mine.id = t.session_id where mine.user_id = ${current.userId} and t.created_at < ${weekAgo})`;
  const mainCast = sql`exists (select 1 from ${characters} join ${persons} on ${persons.id} = ${characters.personId} where ${characters.storylineId} = ${current.storylineId} and ${persons.castTier} = 'main' and not ${persons.isSelf})`;
  const conversation = sql`exists (select 1 from ${storyTurns} join ${turnSurfaces} on ${turnSurfaces.turnId} = ${storyTurns.id} and ${turnSurfaces.position} = 0 where ${storyTurns.sessionId} = ${current.sessionId} and ${storyTurns.setAsideAt} is null and ${turnSurfaces.type} in (${IMESSAGE_TYPE}, ${DM_TYPE}) and ${storyTurns.turnOrder} = (select max(latest.turn_order) from ${storyTurns} latest where latest.session_id = ${current.sessionId} and latest.set_aside_at is null) and (${storyTurns.selectedChoiceId} is null or exists (select 1 from ${turnChoices} where ${turnChoices.id} = ${storyTurns.selectedChoiceId} and btrim(coalesce(${turnChoices.reply}, '')) <> '')))`;

  // The cheap rule-outs here, so the batch is players who may qualify, the
  // most recently away first: nothing owed, away 45 minutes but not past the
  // last reach-out's day, a beat played (answered, or left open), no beat the
  // server wrote still waiting unanswered (but an earlier reach-out they
  // haven't been back to, which a later one replaces: `mayReplace`), someone
  // who could send it, and no
  // text still to land (one already due later than now would land on or
  // after the day the next one could). The exact rules follow (`consider`).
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
        sql`greatest(${current.lastActiveAt}, coalesce(${current.lastSeenAt}, ${current.lastActiveAt})) >= ${gone}`,
        sql`exists (select 1 from ${storyTurns} where ${storyTurns.sessionId} = ${current.sessionId} and ${storyTurns.setAsideAt} is null)`,
        sql`not exists (select 1 from ${storyTurns} where ${storyTurns.sessionId} = ${current.sessionId} and ${storyTurns.setAsideAt} is null and ${storyTurns.selectedChoiceId} is null and ${storyTurns.writtenBySweep} and (not ${storyTurns.reachOut} or ${storyTurns.createdAt} < greatest(${current.lastActiveAt}, coalesce(${current.lastSeenAt}, ${current.lastActiveAt}))))`,
        sql`not exists (select 1 from ${storylineSessions} mine where mine.user_id = ${current.userId} and mine.morning_text_due_at > ${now})`,
        sql`(${newPlayer} or ${mainCast} or ${conversation})`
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
        writtenBySweep: storyTurns.writtenBySweep,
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
  const [answered] = openTurnId
    ? await db
        .select({ n: count() })
        .from(storyTurns)
        .where(
          and(
            eq(storyTurns.sessionId, s.sessionId),
            isNull(storyTurns.setAsideAt),
            isNotNull(storyTurns.selectedChoiceId)
          )
        )
    : [{ n: 1 }];
  // When they were last here themselves: a beat the server wrote since isn't them.
  const awaySince = new Date(
    Math.max(
      s.lastActiveAt.getTime(),
      s.lastSeenAt?.getTime() ?? 0,
      latest && !latest.writtenBySweep ? latest.createdAt.getTime() : 0
    )
  );
  const lastGivenAt = morning?.at ? new Date(morning.at) : null;
  // An earlier reach-out still waiting, which they haven't been back to: the
  // next one takes its place, so there's never more than one (`mayReplace`).
  const replaces =
    openTurnId !== null && latest?.writtenBySweep === true
      ? await mayReplaceBeat(db, s, openTurnId)
      : false;
  const awayDay = reachOutDay({ awaySince, dueAt, lastGivenAt, timeZone });
  const allowed = morningTextAllowed({
    isGuest: false,
    storyOpen: true,
    replyOwed: false,
    latestBeat: latest ? (openTurnId ? 'open' : 'answered') : null,
    answeredBeats: answered?.n ?? 0,
    // A beat the sweep wrote, whatever became of its notification, is never
    // set aside for another: but an unopened reach-out, for the next one.
    openBeatFromSweep: openTurnId !== null && latest?.writtenBySweep === true && !replaces,
    lastActivityAt: new Date(lastActivity),
    sinceFirstBeatMs: firstAt ? now.getTime() - firstAt.getTime() : null,
    lastMorningDueAt: lastGivenAt,
    dueAt,
    awayDay,
    timeZone,
    now,
  });
  if (!allowed || !firstAt || awayDay === null) return 'skipped';

  // Their own story waits at this break: the break is theirs to take.
  if (await ownStoryWaitsAtBreak(s.userId, s.sessionId)) return 'ownStory';

  const visible = contextAsOf(
    await assembleStorylineContext(s.userId, s.storylineId),
    s.playheadOrder
  );
  const sender = await reachOutSenderFor(
    db,
    s.userId,
    s.sessionId,
    visible,
    s.storylineId,
    now,
    true
  );
  if (!sender) return 'noSender';

  const set = await db.transaction((tx) => setMorningText(tx, s.sessionId, dueAt, openTurnId));
  if (!set) return 'skipped';

  await withIosClient(() =>
    track(s.userId, {
      name: 'morning_text_set',
      properties: {
        source: sender.source,
        reason: sender.reason,
        away_day: awayDay,
        day: dayOfPlay(now.getTime() - firstAt.getTime()),
        open_beat: openTurnId !== null && !replaces,
        replaces,
      },
    })
  );
  return 'set';
}
