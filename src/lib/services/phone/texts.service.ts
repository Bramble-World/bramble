import { storiesOnly, type Reading } from '../life/reading';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  persons,
  storylines,
  storylineSessions,
  storyTurns,
  turnChoices,
  turnSurfaces,
} from '@/db/schema/tables';
import { NotFoundError } from '@/lib/utils/errors';
import { phoneAppsCovers } from '@/lib/phone/rollout';
import { textThreads, type TextBeat, type TextThread } from '@/lib/phone/texts';
import { IMESSAGE_TYPE } from '@/lib/surfaces/imessage.surface';
import {
  resolveSurfaces,
  surfacePersonIds,
  type ResolvedImessageNotifications,
  type SurfacePerson,
} from '@/lib/surfaces';
import type { PublicUser } from '../users/users.types';
import { MAX_THREAD_MESSAGES, unmetBySession } from './dms.service';

/**
 * The texts app's history (`GET /api/v1/me/phone/texts`, `…/texts/{personId}`):
 * every text the player has been sent, in every story, by person, and the
 * replies they sent. The DM app's design (`dms.service.ts`), read from the
 * `imessage_notifications` surfaces instead; nothing about a text is stored
 * twice.
 *
 * - Only the player's own sessions, so a story for two is only ever their
 *   own side, and a deleted story (a ChatGPT story deleted in ChatGPT, or the
 *   whole account) takes its texts with it.
 * - Only beats that have been written, which are never past the playthrough's
 *   playhead, and only people the player has met: every sender was met when
 *   the beat was written, and a text naming someone they haven't met yet in
 *   that story is left out.
 * - A guest, or a player `PHONE_APPS` doesn't cover, has no history.
 */

/** The newest beats of texts a list reads. Far above anyone's real count. */
const MAX_BEATS = 1000;

/** A thread and the title of the story its last message is in. */
export type TitledTextThread = { thread: TextThread; storyTitle: string };

function hasPhone(user: PublicUser): boolean {
  return !user.isGuest && phoneAppsCovers(user.role === 'admin');
}

/** Every texts thread, newest first. Empty for a guest or a player not covered. */
export async function textThreadList(
  user: PublicUser,
  reading: Reading = {}
): Promise<TitledTextThread[]> {
  if (!hasPhone(user)) return [];
  const { beats, titles } = await textBeats(user.id, undefined, reading);
  return textThreads(beats, await unmetBySession(user.id, beats)).map((thread) =>
    titled(thread, titles)
  );
}

/**
 * One person's thread across every story, oldest first, at most
 * `MAX_THREAD_MESSAGES` (the newest). 404 for someone who isn't the player's,
 * has never texted them, or when the player has no phone history.
 */
export async function textThread(
  user: PublicUser,
  personId: string,
  reading: Reading = {}
): Promise<TitledTextThread & { truncated: boolean }> {
  if (!hasPhone(user)) throw new NotFoundError('Thread', personId);
  const { beats, titles } = await textBeats(user.id, personId, reading);
  const thread = textThreads(beats, await unmetBySession(user.id, beats)).find(
    (t) => t.person.id === personId
  );
  if (!thread) throw new NotFoundError('Thread', personId);
  const truncated = thread.messages.length > MAX_THREAD_MESSAGES;
  return {
    ...titled({ ...thread, messages: thread.messages.slice(-MAX_THREAD_MESSAGES) }, titles),
    truncated,
  };
}

function titled(thread: TextThread, titles: ReadonlyMap<string, string>): TitledTextThread {
  const last = thread.messages[thread.messages.length - 1];
  return { thread, storyTitle: titles.get(last.storylineId) ?? '' };
}

/**
 * The player's beats of texts, oldest first, and their stories' titles; only
 * beats with a text from `personId` when it's given (the whole beat, so the
 * reply goes to whoever texted last).
 */
async function textBeats(
  userId: string,
  personId?: string,
  reading: Reading = {}
): Promise<{ beats: TextBeat[]; titles: Map<string, string> }> {
  const rows = await db
    .select({
      turnId: storyTurns.id,
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
      storyTitle: storylines.title,
      arrivedAt: storyTurns.createdAt,
      answeredAt: storyTurns.respondedAt,
      isEnding: storyTurns.isEnding,
      reply: turnChoices.reply,
      type: turnSurfaces.type,
      version: turnSurfaces.version,
      payload: turnSurfaces.payload,
    })
    .from(turnSurfaces)
    .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(turnChoices, eq(turnChoices.id, storyTurns.selectedChoiceId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(turnSurfaces.type, IMESSAGE_TYPE),
        isNull(storyTurns.setAsideAt),
        storiesOnly(reading),
        personId
          ? sql`${turnSurfaces.payload} -> 'notifications' @> ${JSON.stringify([{ personId }])}::jsonb`
          : undefined
      )
    )
    .orderBy(desc(storyTurns.createdAt), desc(storyTurns.turnOrder), desc(turnSurfaces.position))
    .limit(MAX_BEATS);

  // Senders are looked up among the player's own people only.
  const ids = surfacePersonIds(rows);
  const people = new Map<string, SurfacePerson>();
  if (ids.length) {
    const found = await db
      .select({ id: persons.id, name: persons.name, isSelf: persons.isSelf })
      .from(persons)
      .where(and(eq(persons.userId, userId), inArray(persons.id, ids)));
    for (const person of found) people.set(person.id, person);
  }

  const titles = new Map<string, string>();
  const beats = rows.reverse().flatMap((row): TextBeat[] => {
    // A row this build can't read, or whose senders are all gone, is skipped.
    const [surface] = resolveSurfaces([row], people);
    if (surface?.type !== IMESSAGE_TYPE) return [];
    titles.set(row.storylineId, row.storyTitle);
    return [
      {
        turnId: row.turnId,
        sessionId: row.sessionId,
        storylineId: row.storylineId,
        arrivedAt: new Date(row.arrivedAt),
        answeredAt: row.answeredAt ? new Date(row.answeredAt) : null,
        isEnding: row.isEnding,
        reply: row.reply,
        surface: surface as ResolvedImessageNotifications,
      },
    ];
  });
  return { beats, titles };
}
