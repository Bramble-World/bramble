import { storiesOnly, type Reading } from '../life/reading';
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  eventParticipants,
  events,
  persons,
  storylineSessions,
  storyTurns,
  turnChoices,
  turnSurfaces,
} from '@/db/schema/tables';
import { NotFoundError } from '@/lib/utils/errors';
import { unmetNames } from '@/lib/life/shown';
import { phoneAppsCovers } from '@/lib/phone/rollout';
import { dmThreads, type DmBeat, type DmThread } from '@/lib/phone/dms';
import { DM_TYPE } from '@/lib/surfaces/dm.surface';
import {
  resolveSurfaces,
  surfacePersonIds,
  type ResolvedDmMessages,
  type SurfacePerson,
} from '@/lib/surfaces';
import type { PublicUser } from '../users/users.types';

/**
 * The DM app's history (`GET /api/v1/me/phone/dms`, `…/dms/{personId}`):
 * every DM the player has been sent, in every story, by person. Read-only, and
 * built from the turns themselves (`src/lib/phone/dms.ts`), so nothing about a
 * DM is stored twice.
 *
 * - Only the player's own sessions, so a story for two is only ever their
 *   own side, and a deleted story (a ChatGPT story deleted in ChatGPT, or the
 *   whole account) takes its DMs with it.
 * - Only people the player has met: every sender was met when the beat was
 *   written, and a message naming someone they haven't met yet in that story
 *   is left out.
 * - A guest, or a player `PHONE_APPS` doesn't cover, has no history.
 */

/** The newest DM beats a list reads. Far above anyone's real count. */
const MAX_BEATS = 1000;
/** The newest messages a thread returns. */
export const MAX_THREAD_MESSAGES = 200;

function hasPhone(user: PublicUser): boolean {
  return !user.isGuest && phoneAppsCovers(user.role === 'admin');
}

/** Every DM thread, newest first. Empty for a guest or a player not covered. */
export async function dmThreadList(user: PublicUser, reading: Reading = {}): Promise<DmThread[]> {
  if (!hasPhone(user)) return [];
  const beats = await dmBeats(user.id, undefined, reading);
  return dmThreads(beats, await unmetBySession(user.id, beats));
}

/**
 * One person's thread across every story, oldest first, at most
 * `MAX_THREAD_MESSAGES` (the newest). 404 for someone who isn't the player's,
 * has never DMed them, or when the player has no phone history.
 */
export async function dmThread(
  user: PublicUser,
  personId: string,
  reading: Reading = {}
): Promise<{ thread: DmThread; truncated: boolean }> {
  if (!hasPhone(user)) throw new NotFoundError('Thread', personId);
  const beats = await dmBeats(user.id, personId, reading);
  const [thread] = dmThreads(beats, await unmetBySession(user.id, beats));
  if (!thread) throw new NotFoundError('Thread', personId);
  const truncated = thread.messages.length > MAX_THREAD_MESSAGES;
  return {
    thread: { ...thread, messages: thread.messages.slice(-MAX_THREAD_MESSAGES) },
    truncated,
  };
}

/** The player's DM beats, oldest first; one person's when `personId` is given. */
async function dmBeats(
  userId: string,
  personId?: string,
  reading: Reading = {}
): Promise<DmBeat[]> {
  const rows = await db
    .select({
      turnId: storyTurns.id,
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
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
    .leftJoin(turnChoices, eq(turnChoices.id, storyTurns.selectedChoiceId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(turnSurfaces.type, DM_TYPE),
        isNull(storyTurns.setAsideAt),
        storiesOnly(reading),
        personId ? sql`${turnSurfaces.payload} ->> 'personId' = ${personId}` : undefined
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

  return rows.reverse().flatMap((row) => {
    // A row this build can't read, or whose sender is gone, is skipped.
    const [surface] = resolveSurfaces([row], people);
    if (surface?.type !== DM_TYPE) return [];
    return [
      {
        turnId: row.turnId,
        sessionId: row.sessionId,
        storylineId: row.storylineId,
        arrivedAt: new Date(row.arrivedAt),
        answeredAt: row.answeredAt ? new Date(row.answeredAt) : null,
        isEnding: row.isEnding,
        reply: row.reply,
        surface: surface as ResolvedDmMessages,
      },
    ];
  });
}

/**
 * Per session, the first names of people in its story the player hasn't met
 * by where they are in it (`unmetNames`), from the timeline alone, so a list
 * and a thread read the same. A DM's own sender is met by it (`dmThreads`).
 * post's inbox reads it too (`post.service.ts`).
 */
export async function unmetBySession(
  userId: string,
  beats: readonly Pick<DmBeat, 'sessionId' | 'storylineId'>[]
): Promise<Map<string, string[]>> {
  const sessionIds = [...new Set(beats.map((b) => b.sessionId))];
  if (sessionIds.length === 0) return new Map();
  const storylineIds = [...new Set(beats.map((b) => b.storylineId))];

  const [cast, metRows] = await Promise.all([
    db
      .select({
        storylineId: characters.storylineId,
        characterId: characters.id,
        personId: characters.personId,
        name: persons.name,
        isSelf: persons.isSelf,
      })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(and(inArray(characters.storylineId, storylineIds), eq(persons.userId, userId))),
    db
      .selectDistinct({
        sessionId: storylineSessions.id,
        characterId: eventParticipants.characterId,
      })
      .from(storylineSessions)
      .innerJoin(
        events,
        and(
          eq(events.storylineId, storylineSessions.storylineId),
          lte(events.narrativeOrder, storylineSessions.playheadOrder)
        )
      )
      .innerJoin(eventParticipants, eq(eventParticipants.eventId, events.id))
      .where(and(inArray(storylineSessions.id, sessionIds), eq(storylineSessions.userId, userId)))
      .orderBy(asc(storylineSessions.id)),
  ]);

  const unmet = new Map<string, string[]>();
  for (const sessionId of sessionIds) {
    const storylineId = beats.find((b) => b.sessionId === sessionId)!.storylineId;
    const everyone = cast.filter((c) => c.storylineId === storylineId);
    const metIds = new Set(
      metRows.filter((r) => r.sessionId === sessionId).map((r) => r.characterId)
    );
    const met = everyone.filter((c) => c.isSelf || metIds.has(c.characterId));
    unmet.set(sessionId, unmetNames(everyone, met));
  }
  return unmet;
}
