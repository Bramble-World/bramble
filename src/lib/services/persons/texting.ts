import { and, eq, sql } from 'drizzle-orm';
import { persons } from '@/db/schema/tables';
import type { TextingProfile } from '@/lib/voices/texting';
import { Executor } from '../executor';

/**
 * Gives a person a texting profile when they have none, keeping the rest of
 * their voice profile. One that has one keeps it: Maya texts like Maya in
 * every story, whatever a later story's writer imagined for her role.
 */
export async function fillTexting(
  tx: Executor,
  personId: string,
  texting: TextingProfile
): Promise<boolean> {
  const filled = await tx
    .update(persons)
    .set({
      voiceProfile: sql`coalesce(${persons.voiceProfile}, '{}'::jsonb) || jsonb_build_object('texting', ${JSON.stringify(texting)}::jsonb)`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(persons.id, personId), sql`${persons.voiceProfile} -> 'texting' is null`))
    .returning({ id: persons.id });
  return filled.length > 0;
}
