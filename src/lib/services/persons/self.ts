import { and, eq } from 'drizzle-orm';
import { db } from '@/index';
import { persons } from '@/db/schema/tables';
import { ConflictError } from '@/lib/utils/errors';
import { Executor } from '../executor';
import { GUEST_SELF_NAME } from '../guests/guests.service';

/** How the story refers to someone: the values `chk_persons_pronouns` allows. */
export const PRONOUNS = ['he', 'she', 'they'] as const;
export type Pronouns = (typeof PRONOUNS)[number];

/**
 * The player's own person, made now if they have none, inside the caller's
 * transaction.
 *
 * Guests get theirs with the row (`createGuest`), but a Clerk-provisioned
 * account still does not (invariants.md §5), so anything that needs the player
 * as a person goes through here.
 *
 * Race-safe: two callers that both find none both insert, the partial unique
 * index (`idx_persons_one_self_per_user`) lets one through, the other's insert
 * does nothing, and its read again finds the winner's. Untargeted, as
 * `insertPersonIfAbsent` is: a self row carries no contact ref, so the
 * one-self index is the only one it can hit.
 *
 * `getOrCreateSelfPerson` (persons.service.ts) is the same find-or-insert
 * outside a transaction, with the name an import found; keep the two in step.
 *
 * Made before any import, it's named "You" (`GUEST_SELF_NAME`), and a later
 * Mac import finds it and keeps that name rather than renaming it.
 */
export async function ensureSelfPerson(tx: Executor, userId: string): Promise<{ id: string }> {
  const find = async () =>
    (
      await tx
        .select({ id: persons.id })
        .from(persons)
        .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)))
        .limit(1)
    )[0];

  const existing = await find();
  if (existing) return existing;

  const [inserted] = await tx
    .insert(persons)
    .values({ userId, name: GUEST_SELF_NAME, isSelf: true })
    .onConflictDoNothing()
    .returning({ id: persons.id });
  if (inserted) return inserted;

  const raced = await find();
  if (!raced) throw new ConflictError('Could not provision the account holder as a person');
  return raced;
}

/** The player's own pronouns, or null when unset or they have no self person. */
export async function ownPronouns(userId: string): Promise<Pronouns | null> {
  const [self] = await db
    .select({ pronouns: persons.pronouns })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)))
    .limit(1);
  return self?.pronouns ?? null;
}

/**
 * Sets the player's own pronouns, on their self person (made now if need be).
 * The value only ever goes to this column and, from there, to the story prompts.
 */
export async function setOwnPronouns(userId: string, pronouns: Pronouns): Promise<Pronouns> {
  return db.transaction(async (tx) => {
    const self = await ensureSelfPerson(tx, userId);
    await tx
      .update(persons)
      .set({ pronouns })
      .where(and(eq(persons.id, self.id), eq(persons.userId, userId)));
    return pronouns;
  });
}
