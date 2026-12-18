import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { db } from '@/index';
import { duetCrossings, duets, persons, users } from '@/db/schema/tables';
import { env } from '@/env';
import { redis } from '@/lib/redis/client';
import { forgetDuetPartner } from '../duets/duets.service';
import { lockPlayerCanon } from '../life/canon.service';
import { lockPlayerLife } from '../life/your-life.service';

/**
 * Wipes an admin account's play and keeps the account, so the team can start
 * over as a new player would (`src/scripts/reset-play.ts`).
 *
 * **What goes** is everything the account has played: every storyline and
 * playthrough (beats, surfaces, choices, endings, episodes, pauses, held
 * pushes, the morning text, remembered notes), the people met in them and
 * everything about them (standings, facts, relationships, motifs, soon's
 * plans), the player's canon and "your life", the stories written for them
 * (ChatGPT's and their side of a story for two) with what ChatGPT sent, their
 * reports, their pushes' record and their Mac imports. The phone's apps (DMs,
 * texts, tab, post) are read from the beats, so they go with them.
 *
 * **What stays** is the account: the `users` row (Clerk identity, role,
 * preferences, notification switch, time zone, onboarding and guest flags),
 * its registered devices, its own person (name and pronouns; its cast tier and
 * voice are cleared), the invites it sent or accepted, and its reborn answers
 * with the pool stories written from them (other players' stories, which the
 * player is never offered anyway).
 *
 * **A story for two** is left as if this account had been deleted: the other
 * player's side carries on, with this player's character renamed
 * (`forgetDuetPartner`, as account deletion does), and the duet no longer
 * names this account.
 *
 * Every table a player's rows can be in is in `RESET_STEPS` or `KEPT_TABLES`;
 * `reset-play.integration.test.ts` fails when a new table is in neither.
 */

/**
 * Tables the reset never deletes from. `persons` loses everyone but the
 * player's own person, and `story_templates` only the stories written for this
 * player: both are in `RESET_STEPS` too.
 */
export const KEPT_TABLES = [
  'users',
  'push_devices',
  'invites',
  'reborn_answers',
  // The pair's link, detached from this account (see above); the other side's.
  'duets',
  // Global: the premises stories for two are written from.
  'duet_premises',
] as const;

/**
 * One table's rows. `counted` rows are only counted here: a later step's
 * cascade deletes them (a beat's choices go with the beat, as deleting them
 * first would reopen every answered beat, and a session holds one open beat).
 */
type Step = { table: string; where: (userId: string) => SQL; counted?: true };

const u = (userId: string) => sql`${userId}::uuid`;
const own = (table: string) => (userId: string) =>
  sql`${sql.identifier(table)}.user_id = ${u(userId)}`;
const ownStorylines = (userId: string) =>
  sql`(select id from storylines where user_id = ${u(userId)})`;
const ownSessions = (userId: string) =>
  sql`(select id from storyline_sessions where user_id = ${u(userId)})`;
const ownTurns = (userId: string) =>
  sql`(select id from story_turns where session_id in ${ownSessions(userId)})`;
const otherPeople = (userId: string) =>
  sql`(select id from persons where user_id = ${u(userId)} and not is_self)`;
const ownMotifs = (userId: string) => sql`(select id from motifs where user_id = ${u(userId)})`;

/**
 * The deletes, children before parents, so each table's count is its own
 * rows rather than whatever a cascade took with it.
 */
export const RESET_STEPS: readonly Step[] = [
  { table: 'turn_surfaces', where: (id) => sql`turn_id in ${ownTurns(id)}` },
  // Deleted with their beats, below.
  { table: 'turn_choices', where: (id) => sql`turn_id in ${ownTurns(id)}`, counted: true },
  { table: 'push_sends', where: own('push_sends') },
  {
    table: 'duet_crossings',
    where: (id) => sql`to_user_id = ${u(id)} or to_storyline_id in ${ownStorylines(id)}`,
  },
  {
    table: 'plan_people',
    where: (id) => sql`plan_id in (select id from plans where user_id = ${u(id)})`,
  },
  { table: 'plans', where: own('plans') },
  { table: 'story_reports', where: own('story_reports') },
  { table: 'story_recasts', where: own('story_recasts') },
  // The life game: a dealt life not started, or the record of one that was.
  { table: 'life_deals', where: own('life_deals') },
  { table: 'life_story_lines', where: own('life_story_lines') },
  { table: 'player_life_changes', where: own('player_life_changes') },
  { table: 'player_life', where: own('player_life') },
  { table: 'player_canon_household', where: own('player_canon_household') },
  { table: 'player_canon', where: own('player_canon') },
  { table: 'person_facts', where: own('person_facts') },
  { table: 'person_standing_changes', where: own('person_standing_changes') },
  { table: 'person_standings', where: own('person_standings') },
  { table: 'person_relationships', where: own('person_relationships') },
  {
    table: 'motif_occurrences',
    where: (id) => sql`motif_id in ${ownMotifs(id)} or storyline_id in ${ownStorylines(id)}`,
  },
  {
    table: 'motif_participants',
    where: (id) => sql`motif_id in ${ownMotifs(id)} or person_id in ${otherPeople(id)}`,
  },
  { table: 'motifs', where: own('motifs') },
  {
    table: 'relationship_states',
    where: (id) =>
      sql`relationship_id in (select id from character_relationships where storyline_id in ${ownStorylines(id)})`,
  },
  {
    table: 'event_participants',
    where: (id) =>
      sql`event_id in (select id from events where storyline_id in ${ownStorylines(id)})`,
  },
  { table: 'context_entries', where: (id) => sql`storyline_id in ${ownStorylines(id)}` },
  { table: 'character_relationships', where: (id) => sql`storyline_id in ${ownStorylines(id)}` },
  {
    table: 'storyline_links',
    where: (id) =>
      sql`storyline_a_id in ${ownStorylines(id)} or storyline_b_id in ${ownStorylines(id)}`,
  },
  { table: 'story_turns', where: (id) => sql`session_id in ${ownSessions(id)}` },
  { table: 'storyline_sessions', where: own('storyline_sessions') },
  { table: 'events', where: (id) => sql`storyline_id in ${ownStorylines(id)}` },
  { table: 'characters', where: (id) => sql`storyline_id in ${ownStorylines(id)}` },
  { table: 'storylines', where: own('storylines') },
  { table: 'persons', where: (id) => sql`user_id = ${u(id)} and not is_self` },
  // Written for this player alone: from ChatGPT, and their side of a story for two.
  {
    table: 'story_templates',
    where: (id) => sql`user_id = ${u(id)} and origin in ('chatgpt', 'duet')`,
  },
  { table: 'chatgpt_contexts', where: own('chatgpt_contexts') },
  { table: 'imports', where: own('imports') },
];

export type ResetPlayResult =
  | { outcome: 'no_account' }
  | { outcome: 'not_admin' }
  | {
      outcome: 'reset' | 'dry_run';
      userId: string;
      /** Rows deleted (or that would be), per table. */
      deleted: Record<string, number>;
      /** Stories for two this account was in, now carrying on without it. */
      duetsLeft: number;
    };

/** Rolls the dry run's transaction back once it has counted. */
class DryRun extends Error {
  constructor(readonly result: ResetPlayResult) {
    super('dry run');
  }
}

/**
 * Resets the play of the admin account with this email. With `write: false`
 * it does every step in a transaction and rolls it back, so the counts are
 * exactly what a real run would delete, and nothing is written.
 */
export async function resetPlay(
  email: string,
  options: { write: boolean }
): Promise<ResetPlayResult> {
  const [user] = await db
    .select({ id: users.id, role: users.role, isGuest: users.isGuest })
    .from(users)
    .where(and(eq(users.email, email.trim().toLowerCase()), isNull(users.deletedAt)));
  if (!user) return { outcome: 'no_account' };
  // The team's own accounts only: this is never a way to touch a player's.
  if (user.role !== 'admin' || user.isGuest) return { outcome: 'not_admin' };
  const userId = user.id;

  let importIds: string[] = [];
  try {
    const result = await db.transaction(async (tx) => {
      // Serialise with the player's own writers: the row (as imports do), the
      // canon and "your life". A beat being written holds its session's row,
      // which the deletes below wait for.
      const [locked] = await tx
        .select({ role: users.role })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (locked?.role !== 'admin') return { outcome: 'not_admin' } as const;
      await lockPlayerCanon(tx, userId);
      await lockPlayerLife(tx, userId);

      const deleted: Record<string, number> = {};

      // Stories for two: what crossed from this side goes (forgetCrossingsFrom,
      // inside forgetDuetPartner), counted here first.
      const pairs = await tx
        .select({ id: duets.id, a: duets.sideAUserId })
        .from(duets)
        .where(or(eq(duets.sideAUserId, userId), eq(duets.sideBUserId, userId)));
      let crossedFrom = 0;
      for (const pair of pairs) {
        const fromSide = pair.a === userId ? 'a' : 'b';
        const [{ n }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(duetCrossings)
          .where(and(eq(duetCrossings.duetId, pair.id), eq(duetCrossings.fromSide, fromSide)));
        crossedFrom += n;
      }
      await forgetDuetPartner(tx, userId);

      importIds = (
        await tx.execute<{ id: string }>(sql`select id from imports where user_id = ${u(userId)}`)
      ).rows.map((r) => r.id);

      for (const step of RESET_STEPS) {
        const from = sql`from ${sql.identifier(step.table)} where ${step.where(userId)}`;
        if (step.counted) {
          const counted = await tx.execute<{ n: number }>(sql`select count(*)::int as n ${from}`);
          deleted[step.table] = counted.rows[0].n;
        } else {
          deleted[step.table] = (await tx.execute(sql`delete ${from}`)).rowCount ?? 0;
        }
      }
      deleted.duet_crossings += crossedFrom;

      // The pair carries on without this account, as it would had it been deleted.
      await tx.update(duets).set({ sideAUserId: null }).where(eq(duets.sideAUserId, userId));
      await tx.update(duets).set({ sideBUserId: null }).where(eq(duets.sideBUserId, userId));

      // Their own person stays, with its name and pronouns; what play put on it goes.
      await tx
        .update(persons)
        .set({ voiceProfile: null, castTier: null, castTierAt: null })
        .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));

      const done = {
        outcome: options.write ? 'reset' : 'dry_run',
        userId,
        deleted,
        duetsLeft: pairs.length,
      } as const;
      if (!options.write) throw new DryRun(done);
      return done;
    });
    if (result.outcome === 'reset') await forgetTranscripts(importIds);
    return result;
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    throw error;
  }
}

/**
 * The only Redis keys tied to a player's play: a Mac import's transcript
 * (`import:{id}`, ciphertext that expires on its own within 30 minutes). The
 * ChatGPT link keys are a hash of the account and the note, so they can't be
 * found by account; they expire within 30 minutes too.
 */
async function forgetTranscripts(importIds: string[]): Promise<void> {
  if (!env.REDIS_URL || importIds.length === 0) return;
  await redis('a reset forgets its transcripts').del(...importIds.map((id) => `import:${id}`));
}
