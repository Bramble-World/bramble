import { and, eq, isNull, ne, or } from 'drizzle-orm';
import { db } from '@/index';
import { users } from '@/db/schema/tables';
import { canonicalTimeZone } from '@/lib/phone/soon/dates';
import type { PublicUser } from './users.types';

/**
 * The player's time zone, from the app: `X-Bramble-Timezone: America/New_York`
 * on every request, an IANA name. soon, the phone's calendar, puts a plan the
 * story makes on the real coming date in it (`src/lib/phone/soon/dates.ts`).
 *
 * Kept on the account (`users.time_zone`) whenever a request brings a valid
 * one that differs from what's stored. Anything else is ignored, never
 * refused: a missing header (an older app, the web, curl), an empty one, or a
 * name that isn't a zone this server knows leaves the stored one as it was,
 * and the request is served as usual. A guest's is never kept: their story is
 * the first one, which has no calendar, and an account's next request sends it.
 */
export const TIME_ZONE_HEADER = 'x-bramble-timezone';

/** The request's time zone, canonically spelt, if it's a valid IANA name; else null. */
export function requestTimeZone(request: Request): string | null {
  const value = request.headers.get(TIME_ZONE_HEADER)?.trim();
  return value ? canonicalTimeZone(value) : null;
}

/**
 * Stores the request's time zone on the account when it's valid and new. One
 * conditional update by primary key, which matches (and locks) nothing when
 * the zone is already stored, so it costs a lookup on most requests. Not
 * remembered in the process: another server may have stored another zone
 * since. Never throws: a failure is logged and the request goes on.
 */
export async function rememberTimeZone(user: PublicUser, request: Request): Promise<void> {
  if (user.isGuest) return;
  const zone = requestTimeZone(request);
  if (!zone) return;
  try {
    await db
      .update(users)
      .set({ timeZone: zone })
      .where(and(eq(users.id, user.id), or(isNull(users.timeZone), ne(users.timeZone, zone))));
  } catch (error) {
    // The zone only, never the user's id: the log is structural.
    console.warn(
      JSON.stringify({
        event: 'time_zone_store_failed',
        as: (error as { code?: string })?.code ?? 'unknown',
      })
    );
  }
}

/** The stored zone, for the calendar's maths. Null when none has been sent. */
export async function storedTimeZone(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ timeZone: users.timeZone })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.timeZone ?? null;
}
