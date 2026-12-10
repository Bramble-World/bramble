import { eq, sql } from 'drizzle-orm';
import { persons } from '@/db/schema/tables';
import { readTexting, textingIsCurrent, type TextingProfile } from '@/lib/voices/texting';
import { Executor } from '../executor';

/**
 * Gives a person a texting profile when they have none they can be read by,
 * keeping the rest of their voice profile. One that has a readable one keeps
 * it: Maya texts like Maya in every story, whatever a later story's writer
 * imagined for her role. One whose stored value can't be read (`readTexting`)
 * counts as having none, as everywhere that reads it, so it can be filled.
 * With `replaceOutdated` (the rewrite, `ensureTextingVoices`), one written to
 * older rules (`textingIsCurrent`) is replaced too, by a current one only.
 * Without it (a new story's profile for someone already known), the person
 * keeps theirs and it is rewritten from itself, so they still sound like them.
 *
 * Reads the row under a lock, so call it inside a transaction: two writers
 * racing for the same person leave the first one's profile.
 */
export async function fillTexting(
  tx: Executor,
  personId: string,
  texting: TextingProfile,
  { replaceOutdated = false }: { replaceOutdated?: boolean } = {}
): Promise<boolean> {
  const [row] = await tx
    .select({ voiceProfile: persons.voiceProfile })
    .from(persons)
    .where(eq(persons.id, personId))
    .for('update');
  if (!row) return false;
  const existing = readTexting(row.voiceProfile?.texting);
  const replaces = replaceOutdated && !textingIsCurrent(existing) && textingIsCurrent(texting);
  if (existing && !replaces) return false;
  await tx
    .update(persons)
    .set({ voiceProfile: { ...(row.voiceProfile ?? {}), texting }, updatedAt: sql`now()` })
    .where(eq(persons.id, personId));
  return true;
}
