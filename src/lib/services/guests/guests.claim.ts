import { and, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  imports,
  pushDevices,
  pushSends,
  rebornAnswers,
  storyTemplates,
  storyReports,
  motifParticipants,
  motifs,
  personRelationships,
  persons,
  storylineSessions,
  storylines,
  users,
  chatgptContexts,
  personStandings,
  personStandingChanges,
  personFacts,
  storyRecasts,
  playerLife,
  playerCanon,
  playerCanonHousehold,
  playerLifeChanges,
  plans,
  lifeStoryLines,
  lifeDeals,
} from '@/db/schema/tables';
import { ConflictError, ForbiddenError, UnauthorizedError } from '@/lib/utils/errors';
import { track, trackAlias } from '@/lib/analytics/analytics';
import * as userReader from '../users/users.reader';
import { ClerkIdentity } from '../users/users.identity';
import { Executor } from '../executor';
import { lockPlayerLife } from '../life/your-life.service';
import { lockPlayerCanon } from '../life/canon.service';
import { lifeInProgress, lockPlayer } from '../life/deal.service';
import { mergePeopleQuietly } from '../life/merge-people.service';
import { promoteFirstStoryCast } from '../life/cast.service';
import { makeRoomForGuestAnswers } from '../onboarding/reborn-answers.service';

/**
 * Signing up from a guest: the guest's story becomes an account's.
 *
 * Two outcomes, decided by whether the Clerk user already has a row:
 *
 * - **A new account.** The guest's own row becomes the account — it gains a
 *   Clerk id and an email and stops being a guest. Nothing moves, so nothing can
 *   be lost in moving it, and the user id the app has been sending to PostHog
 *   since the first screen is still the user id.
 * - **An existing account.** The guest's story moves into it in one transaction
 *   and the guest row is deleted. The account's world gains the story; the two
 *   "you"s become one.
 *
 * Either way the guest token stops working at once, because it is checked
 * against a row that is no longer a guest, or no longer there.
 */

/**
 * Every table that carries a `user_id` directly, and so must be re-pointed when a
 * guest's story moves into an account.
 *
 * Everything else hangs off one of these — characters off storylines, turns off
 * sessions — and moves with its parent without being touched. A test reads the
 * live schema and fails if a table with `user_id` is added and not listed here,
 * because a missed table would be rows silently left on a guest that is about to
 * be deleted, taking them with it.
 */
export const USER_OWNED_TABLES = [
  persons,
  personRelationships,
  storylines,
  motifs,
  storylineSessions,
  imports,
  pushDevices,
  pushSends,
  rebornAnswers,
  storyTemplates,
  storyReports,
  chatgptContexts,
  personStandings,
  personStandingChanges,
  personFacts,
  storyRecasts,
  playerLife,
  playerLifeChanges,
  lifeStoryLines,
  // soon's plans: a guest never has any (no phone apps), but one would move.
  plans,
  // The reader's canon: moves into an account without one (`makeRoomForGuestCanon`).
  playerCanon,
  playerCanonHousehold,
  // A dealt life not started yet, or the record of one that was (the life
  // game): onboarding deals one before sign-up (`makeRoomForGuestLifeGame`).
  lifeDeals,
] as const;

export type ClaimMethod = 'apple' | 'passkey' | 'email';

/**
 * Attaches a guest to a Clerk identity.
 *
 * `fetchIdentity` is called only when a new account is being made, and is a
 * callback for the same reason it is in `getOrCreateFromClerk`: this layer
 * knows nothing about Clerk beyond its user id.
 *
 * **The Clerk webhook can race this**, because a brand-new Clerk account fires
 * `user.created` at about the moment the app sends this request. If the webhook
 * lands first, the account row exists and this merges into it. If this lands
 * first, the guest row already carries the clerk id and the webhook's insert is
 * a no-op. And if the webhook commits in the instant between this reading "no
 * account" and writing the clerk id, the write hits the unique index, and this
 * re-reads and merges after all.
 */
export async function claimGuest(input: {
  guestId: string;
  clerkId: string;
  fetchIdentity: () => Promise<ClerkIdentity>;
  method?: ClaimMethod;
  /**
   * Where work the player needn't wait for runs: the route passes Next's
   * `after`, so the first season's named person is made main cast after the
   * response (cast tiers are never written on a request a player waits on,
   * invariants.md). Without one (tests, scripts) it runs before returning.
   */
  later?: (work: () => Promise<void>) => void;
}): Promise<{ merged: boolean; userId: string }> {
  const { guestId, clerkId } = input;
  // The guest's first story, read before it moves: its named person becomes
  // main cast once the claim has committed (`promoteFirstStoryCast`).
  const firstStories = await guestFirstStories(guestId);

  let account = await userReader.getUserByClerkId(clerkId);

  if (!account) {
    const identity = await input.fetchIdentity();
    try {
      await becomeAccount(guestId, clerkId, identity);
      await afterClaim(input.later, () => promoteNamedQuietly(guestId, firstStories));
      await reportSignup(guestId, { merged: false, method: input.method });
      return { merged: false, userId: guestId };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      // The write lost to a row that already holds this clerk id or this email.
      account = await userReader.getUserByClerkId(clerkId);
      if (!account) {
        const anyRow = await userReader.getUserByClerkIdIncludingDeleted(clerkId);
        if (anyRow?.deletedAt) throw new ForbiddenError('This account has been deleted');
        throw new ConflictError(`${identity.email} is already registered`);
      }
    }
  }

  await mergeInto(guestId, account.id);
  // The guest's story may have named someone the account already has (the
  // same name and relationship): one person, not two. After the claim has
  // committed, and never failing it.
  await mergePeopleQuietly(account.id);
  const accountId = account.id;
  await afterClaim(input.later, () => promoteNamedQuietly(accountId, firstStories));
  await trackAlias(account.id, guestId);
  await reportSignup(account.id, { merged: true, method: input.method });
  return { merged: true, userId: account.id };
}

/**
 * The guest's first stories told as a season (`storylines.opening_id`, its
 * playthrough `episodic`; build 55 and later): one, in practice. A short first
 * story (an older build, or one written before seasons) keeps its tiers as
 * they were.
 */
async function guestFirstStories(guestId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: storylines.id })
    .from(storylines)
    .innerJoin(storylineSessions, eq(storylineSessions.storylineId, storylines.id))
    .where(
      and(
        eq(storylines.userId, guestId),
        isNotNull(storylines.openingId),
        eq(storylineSessions.episodic, true)
      )
    );
  return rows.map((row) => row.id);
}

/** Runs `work` through `later` when given, or now: either way after the claim has committed. */
async function afterClaim(
  later: ((work: () => Promise<void>) => void) | undefined,
  work: () => Promise<void>
): Promise<void> {
  if (later) later(work);
  else await work();
}

/**
 * The person the guest named is main cast (`promoteFirstStoryCast`). After the
 * claim has committed, and never failing it: a failure is logged (ids and the
 * error's name only) and the tiers are left to the cast judge.
 */
async function promoteNamedQuietly(userId: string, storylineIds: string[]): Promise<void> {
  try {
    await promoteFirstStoryCast(userId, storylineIds);
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'first_story_cast_failed',
        userId,
        as: error instanceof Error ? error.name : 'unknown',
      })
    );
  }
}

async function reportSignup(
  userId: string,
  props: { merged: boolean; method?: ClaimMethod }
): Promise<void> {
  await track(userId, {
    name: 'signup_completed',
    properties: { merged: props.merged, ...(props.method ? { method: props.method } : {}) },
  });
}

/**
 * The live guest row, locked for the rest of the transaction — or a 401.
 *
 * The lock is what makes a claim happen once: two claims of one guest (a double
 * tap, a retry racing its original) serialise here, and the second finds a row
 * that is no longer a guest, or no longer there. Exactly the answer its token
 * would get on any other route.
 */
async function lockLiveGuest(tx: Executor, guestId: string): Promise<void> {
  const [guest] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, guestId),
        eq(users.isGuest, true),
        isNull(users.deletedAt),
        gt(users.guestExpiresAt, sql`now()`)
      )
    )
    .for('update');
  if (!guest) throw new UnauthorizedError();
}

/** The new-account path: the guest row gains the identity and stops being a guest. */
async function becomeAccount(
  guestId: string,
  clerkId: string,
  identity: ClerkIdentity
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLiveGuest(tx, guestId);
    await tx
      .update(users)
      .set({
        clerkId,
        // Lowercased, as every writer of this column does: the partial unique
        // index on it is case-sensitive.
        email: identity.email.toLowerCase(),
        emailVerifiedAt: identity.verified ? new Date() : null,
        role: identity.role,
        isGuest: false,
        guestExpiresAt: null,
        // Only ever needed to limit live guests. An account has no use for it.
        appAttestKeyId: null,
      })
      .where(eq(users.id, guestId));
  });
}

/**
 * Drops the guest's own scales when the account already has some (one row per
 * player). Holds the account's "your life" lock until the claim commits, so a
 * decision settling for the account meanwhile can't create its row between
 * this check and the move (`lockPlayerLife`).
 *
 * `carryBars`: the guest's life is the one the account goes on living (the
 * account had none of its own), so its four bars go onto the account's row
 * before the guest's is dropped. The account's mood and social stay its own.
 */
async function makeRoomForGuestLife(
  tx: Executor,
  guestId: string,
  accountId: string,
  carryBars: boolean
) {
  await lockPlayerLife(tx, accountId);
  const [account] = await tx
    .select({ id: playerLife.id })
    .from(playerLife)
    .where(eq(playerLife.userId, accountId))
    .limit(1);
  if (!account) return;
  if (carryBars) {
    const [guest] = await tx
      .select({
        happiness: playerLife.happiness,
        health: playerLife.health,
        money: playerLife.money,
        reputation: playerLife.reputation,
      })
      .from(playerLife)
      .where(eq(playerLife.userId, guestId))
      .limit(1);
    if (guest) await tx.update(playerLife).set(guest).where(eq(playerLife.id, account.id));
  }
  await tx.delete(playerLife).where(eq(playerLife.userId, guestId));
}

/**
 * The life game, when a guest's play moves into an account that exists: a
 * player lives one life at a time and holds one open deal.
 *
 * - **The account is living a life:** it keeps it, the longer one. A life the
 *   guest started is put away (`dropped_at`: never current, never played on,
 *   kept like any story that was replaced), and a deal the guest hadn't
 *   started is deleted.
 * - **The account isn't:** the guest's life, if they started one, becomes the
 *   account's, with its bars (`carryBars`); and the deal on the phone in hand
 *   is the one kept, so an open deal the account had is deleted for the
 *   guest's, or because a life is now in progress.
 *
 * Returns whether the guest's bars are the ones to keep.
 */
async function makeRoomForGuestLifeGame(
  tx: Executor,
  guestId: string,
  accountId: string
): Promise<{ carryBars: boolean }> {
  const openDeal = (userId: string) =>
    and(eq(lifeDeals.userId, userId), isNull(lifeDeals.startedAt));
  const [accountLife, guestLife] = [
    await lifeInProgress(accountId, tx),
    await lifeInProgress(guestId, tx),
  ];

  if (accountLife) {
    if (guestLife) {
      await tx
        .update(storylineSessions)
        .set({ droppedAt: new Date() })
        .where(eq(storylineSessions.id, guestLife.sessionId));
    }
    await tx.delete(lifeDeals).where(openDeal(guestId));
    return { carryBars: false };
  }

  const [guestDeal] = await tx
    .select({ id: lifeDeals.id })
    .from(lifeDeals)
    .where(openDeal(guestId))
    .limit(1);
  if (guestLife || guestDeal) await tx.delete(lifeDeals).where(openDeal(accountId));
  return { carryBars: guestLife !== null };
}

/**
 * Drops the guest's canon (and who they live with) when the account already
 * has one (one row per player). Holds the account's canon lock until the
 * claim commits, so a decision settling for the account meanwhile can't
 * create its row between this check and the move (`lockPlayerCanon`).
 */
async function makeRoomForGuestCanon(tx: Executor, guestId: string, accountId: string) {
  await lockPlayerCanon(tx, accountId);
  const [account] = await tx
    .select({ id: playerCanon.id })
    .from(playerCanon)
    .where(eq(playerCanon.userId, accountId))
    .limit(1);
  if (!account) return;
  await tx.delete(playerCanonHousehold).where(eq(playerCanonHousehold.userId, guestId));
  await tx.delete(playerCanon).where(eq(playerCanon.userId, guestId));
}

/**
 * The existing-account path: everything the guest owns moves to the account, the
 * two self persons become one, and the guest row is deleted.
 *
 * One transaction, because every intermediate state is wrong in a way that reads
 * as valid: a storyline moved without its people, or two `isSelf` persons on one
 * account (which the one-self index refuses, so the order below matters).
 */
async function mergeInto(guestId: string, accountId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLiveGuest(tx, guestId);
    // Then the account, the lock its own dealing and starting take
    // (`lockPlayer`): without it, the account being dealt or starting a life
    // while this runs could leave two lives in progress, or two open deals.
    // Always the guest's row first and the account's second; nothing else
    // holds one while waiting for the other, so this can't deadlock.
    await lockPlayer(tx, accountId);

    const selfOf = async (userId: string) =>
      (
        await tx
          .select({ id: persons.id, pronouns: persons.pronouns })
          .from(persons)
          .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)))
      )[0];
    const guestSelf = await selfOf(guestId);
    const accountSelf = await selfOf(accountId);

    // First, while the guest's self is still the guest's: fold it into the
    // account's. If the account has none, the guest's simply moves with the
    // rest below and becomes the account's self — still exactly one.
    if (guestSelf && accountSelf) {
      // The player's own pronouns: the account's win when it has them, and
      // otherwise it takes the guest's, which were said more recently than
      // never. With no account self, the guest's move with it below.
      if (!accountSelf.pronouns && guestSelf.pronouns) {
        await tx
          .update(persons)
          .set({ pronouns: guestSelf.pronouns })
          .where(eq(persons.id, accountSelf.id));
      }
      await mergeSelf(tx, guestId, guestSelf.id, accountSelf.id);
    }

    // One answer per question: the guest's, newer, replace the account's.
    await makeRoomForGuestAnswers(tx, guestId, accountId);

    // One "your life" per player: an account that already has one keeps its
    // own, the longer life; the guest's moves only into an account without.
    // The life game first: which life and which deal are kept decides whose
    // four bars are.
    const { carryBars } = await makeRoomForGuestLifeGame(tx, guestId, accountId);
    await makeRoomForGuestLife(tx, guestId, accountId, carryBars);

    // One canon per player, the same way: an account that already has one
    // keeps its own, the longer life; the guest's moves only into one without.
    await makeRoomForGuestCanon(tx, guestId, accountId);

    for (const table of USER_OWNED_TABLES) {
      await tx.update(table).set({ userId: accountId }).where(eq(table.userId, guestId));
    }

    // Everything it owned has moved, so this deletes the row and nothing else.
    await tx.delete(users).where(eq(users.id, guestId));
  });
}

/**
 * Makes the account's self person stand wherever the guest's stood, then
 * deletes the guest's.
 *
 * Three places hold a person id: characters (who plays "you" in each story),
 * motif participants, and person relationships. Turn surfaces hold person ids
 * too, but only of senders, and a sender is never the reader.
 */
async function mergeSelf(
  tx: Executor,
  guestId: string,
  guestSelfId: string,
  accountSelfId: string
): Promise<void> {
  // A storyline casts a person at most once, and the guest's storylines cast
  // only the guest's people, so the account's self is never already there.
  await tx
    .update(characters)
    .set({ personId: accountSelfId })
    .where(eq(characters.personId, guestSelfId));

  // Re-pointed by insert-then-delete rather than update, so a motif the account
  // already shares with itself — impossible today, cheap to be safe about — is
  // deduplicated by the primary key rather than violating it.
  const motifRows = await tx
    .select({ motifId: motifParticipants.motifId })
    .from(motifParticipants)
    .where(eq(motifParticipants.personId, guestSelfId));
  if (motifRows.length) {
    await tx
      .insert(motifParticipants)
      .values(motifRows.map((row) => ({ motifId: row.motifId, personId: accountSelfId })))
      .onConflictDoNothing();
  }

  // Each relationship is re-sorted, because swapping one end can flip which id
  // is lower and the CHECK (a < b) would refuse it; and deduplicated on the
  // pair, which the unique index would otherwise refuse.
  const relationships = await tx
    .select({
      id: personRelationships.id,
      a: personRelationships.personAId,
      b: personRelationships.personBId,
      relationshipType: personRelationships.relationshipType,
    })
    .from(personRelationships)
    .where(
      and(
        eq(personRelationships.userId, guestId),
        sql`${guestSelfId} IN (${personRelationships.personAId}, ${personRelationships.personBId})`
      )
    );
  for (const relationship of relationships) {
    const other = relationship.a === guestSelfId ? relationship.b : relationship.a;
    const [a, b] = [accountSelfId, other].sort();
    await tx
      .insert(personRelationships)
      .values({
        userId: guestId, // moved with the rest of the guest's rows in a moment
        personAId: a,
        personBId: b,
        relationshipType: relationship.relationshipType,
      })
      .onConflictDoNothing();
  }

  // Its relationships and motif rows cascade with it; every one was copied above.
  await tx.delete(persons).where(eq(persons.id, guestSelfId));
}

/**
 * Whether a database error is a unique-index violation (SQLSTATE 23505).
 *
 * Walks the `cause` chain, because drizzle wraps the driver's error in its own
 * "Failed query" error and the code is only on the original.
 */
export function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current; current = (current as { cause?: unknown }).cause) {
    if ((current as { code?: unknown }).code === '23505') return true;
  }
  return false;
}
