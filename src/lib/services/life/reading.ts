import { isNull, type SQL } from 'drizzle-orm';
import { storylineSessions } from '@/db/schema/tables';

/**
 * Who is reading (the life game): `lives: false` for a client that doesn't
 * play lives, which is shown nothing of a life on the account (its people,
 * texts, money, plans or rows), only its stories'. Left out, everything.
 */
export type Reading = { lives?: boolean };

/**
 * The filter for a query over `storyline_sessions`: none for a client that
 * plays lives, and "not a life's session" (`stage IS NULL`, as
 * `isLifeSession`) for one that doesn't.
 */
export function storiesOnly({ lives = true }: Reading = {}): SQL | undefined {
  return lives ? undefined : isNull(storylineSessions.stage);
}
