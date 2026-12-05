import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/index';
import {
  persons,
  storylineSessions,
  storyTurns,
  turnChoices,
  turnSurfaces,
} from '@/db/schema/tables';
import { moreSurfacesCovers } from '@/lib/surfaces/receivable';
import { EMAIL_TYPE, type EmailPayload } from '@/lib/surfaces/email.surface';
import {
  resolveSurfaces,
  surfacePersonIds,
  type ResolvedEmail,
  type SurfacePerson,
} from '@/lib/surfaces';
import { postInbox, type PostBeat, type PostEmail } from '@/lib/post/post';
import { unmetBySession } from '../phone/dms.service';
import type { PublicUser } from '../users/users.types';

/**
 * post's inbox (`GET /api/v1/me/post`): every email the player has been sent,
 * in every story, newest first. Read-only, and built from the turns themselves
 * (`src/lib/post/post.ts`), so nothing about an email is stored twice. The same
 * rules as the DM app's history (`dms.service.ts`):
 *
 * - Only the player's own sessions, so a story for two is only ever their own
 *   side, and a deleted story (a ChatGPT story deleted in ChatGPT, or the whole
 *   account) takes its emails with it.
 * - Only people the player has met: every cast sender was met when the beat
 *   was written, and an email naming someone they haven't met yet in that
 *   story is left out.
 * - A guest, or a player `MORE_SURFACES` doesn't cover, has no inbox.
 */

/**
 * The newest email beats read before the rules above leave some out. Far
 * above `MAX_POST_EMAILS`, as the DM history's is, so the emails left out
 * never shorten a full inbox.
 */
const MAX_BEATS = 1000;

function hasPost(user: PublicUser): boolean {
  return !user.isGuest && moreSurfacesCovers(user.role === 'admin');
}

/** The player's past emails, newest first. Empty for a guest or a player not covered. */
export async function postEmails(user: PublicUser): Promise<PostEmail[]> {
  if (!hasPost(user)) return [];
  const beats = await emailBeats(user.id);
  return postInbox(beats, await unmetBySession(user.id, beats));
}

/** The player's newest email beats, newest first. */
async function emailBeats(userId: string): Promise<PostBeat[]> {
  const rows = await db
    .select({
      turnId: storyTurns.id,
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
      arrivedAt: storyTurns.createdAt,
      answeredAt: storyTurns.respondedAt,
      reply: turnChoices.reply,
      type: turnSurfaces.type,
      version: turnSurfaces.version,
      payload: turnSurfaces.payload,
    })
    .from(turnSurfaces)
    .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .leftJoin(turnChoices, eq(turnChoices.id, storyTurns.selectedChoiceId))
    .where(and(eq(storylineSessions.userId, userId), eq(turnSurfaces.type, EMAIL_TYPE)))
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

  return rows.flatMap((row) => {
    // A row this build can't read, or whose sender is gone, is skipped.
    const [surface] = resolveSurfaces([row], people);
    if (surface?.type !== EMAIL_TYPE) return [];
    // Resolved, so the payload is a readable email's.
    const personId = (row.payload as EmailPayload).fromPersonId;
    return [
      {
        turnId: row.turnId,
        sessionId: row.sessionId,
        storylineId: row.storylineId,
        arrivedAt: new Date(row.arrivedAt),
        answeredAt: row.answeredAt ? new Date(row.answeredAt) : null,
        reply: row.reply,
        fromPerson: personId ? (people.get(personId) ?? null) : null,
        surface: surface as ResolvedEmail,
      },
    ];
  });
}
