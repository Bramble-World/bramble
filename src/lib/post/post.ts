import { firstName, names } from '@/lib/life/shown';
import type { ResolvedEmail, SurfacePerson } from '@/lib/surfaces';

/**
 * post, the laptop's mail app: the player's own past emails, assembled from
 * the beats they have played. Pure: `post.service.ts` reads, this decides what
 * is shown.
 *
 * There is no store of emails. Each one is an `email` surface on one of the
 * player's own beats, and whether they answered it is the choice they picked
 * there: the turns and their surfaces are the only copy, so deleting a story
 * (or the account) deletes its emails with it.
 */

/** The most emails the inbox returns. */
export const MAX_POST_EMAILS = 50;

/** How long a preview is, at most, in characters (code points), "…" included. */
export const POST_PREVIEW_CHARS = 120;

/** One email beat as read: the surface, the beat it was on, and what was picked. */
export type PostBeat = {
  turnId: string;
  sessionId: string;
  storylineId: string;
  /** When the beat was written: when the email arrived. */
  arrivedAt: Date;
  /** When the beat was answered, or null while it's open. */
  answeredAt: Date | null;
  /** The words the player sent with the choice they picked, or null (an action, or not answered). */
  reply: string | null;
  /** Who sent it, when it is someone in the cast; null for a place. */
  fromPerson: SurfacePerson | null;
  surface: ResolvedEmail;
};

export type PostEmail = {
  from: string;
  fromPerson: SurfacePerson | null;
  subject: string;
  preview: string;
  timeLabel: string | null;
  storylineId: string;
  turnId: string;
  at: Date;
  /** The player picked a choice that answered it. */
  replied: boolean;
};

/**
 * The inbox, newest first, at most `MAX_POST_EMAILS`. `unmetIn` gives, per
 * session, the first names of people in that story the player hasn't met by
 * where they are in it (`unmetNames`): an email naming one, in who it's from,
 * its subject or its body, is left out, as a DM naming one is. Its own sender
 * is met by it.
 */
export function postInbox(
  beats: readonly PostBeat[],
  unmetIn: ReadonlyMap<string, readonly string[]>
): PostEmail[] {
  const emails: PostEmail[] = [];
  for (const beat of beats) {
    // Never the player: nobody emails themselves in a story.
    if (beat.fromPerson?.isSelf) continue;
    const own = beat.fromPerson ? firstName(beat.fromPerson.name).toLowerCase() : null;
    const unmet = (unmetIn.get(beat.sessionId) ?? []).filter((n) => n.toLowerCase() !== own);
    const { from, subject, body, timeLabel } = beat.surface;
    if ([from, subject, body].some((text) => unmet.some((name) => names(text, name)))) continue;
    emails.push({
      from,
      fromPerson: beat.fromPerson,
      subject,
      preview: preview(body),
      timeLabel,
      storylineId: beat.storylineId,
      turnId: beat.turnId,
      at: beat.arrivedAt,
      replied: beat.answeredAt !== null && Boolean(beat.reply?.trim()),
    });
  }
  // Newest first, whatever order they came in. Stable, so one beat's order holds.
  return emails.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, MAX_POST_EMAILS);
}

/** The body on one line, cut at a word under `POST_PREVIEW_CHARS` with "…". */
export function preview(body: string): string {
  // By code point, so an emoji is never cut in half.
  const chars = Array.from(body.replace(/\s+/g, ' ').trim());
  if (chars.length <= POST_PREVIEW_CHARS) return chars.join('');
  const cut = chars.slice(0, POST_PREVIEW_CHARS - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > POST_PREVIEW_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
