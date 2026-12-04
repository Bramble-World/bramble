import { env } from '@/env';

/**
 * Phone apps: the phone becomes a phone with apps (texts, DMs, then the bank
 * and the calendar). Beats arrive on the lock screen from any app, and the
 * apps keep the player's whole life across stories.
 *
 * Two gates, and both must hold for a DM to be written:
 *
 * - `PHONE_APPS` covers the player (`phoneAppsCovers`): `admins` (the
 *   default), `on` or `off`, the kill switch.
 * - The app asking for the beat can show them (`clientShowsPhoneApps`, iOS
 *   `MIN_IOS_BUILD_FOR_PHONE_APPS` and later). An older app keeps getting
 *   texts only, whatever the switch says.
 */
export type PhoneAppsRollout = 'admins' | 'on' | 'off';

/** Whether `PHONE_APPS` covers this player. */
export function phoneAppsCovers(
  isAdmin: boolean,
  rollout: PhoneAppsRollout = env.PHONE_APPS
): boolean {
  if (rollout === 'off') return false;
  if (rollout === 'on') return true;
  return isAdmin;
}

/**
 * Whether this player has phone apps on this app: the switch covers them,
 * their app can show them, and they have an account. A guest never does: their
 * story is the first one, and the phone's history is an account's.
 *
 * The one decision behind both the beat writer (`generateTurn`) and
 * `GET /api/me`'s `phoneApps`, so the app shows the phone exactly when DMs
 * can be written.
 */
export function writesPhoneApps(
  player: { isAdmin: boolean; isGuest: boolean },
  clientShowsPhoneApps: boolean | undefined,
  rollout: PhoneAppsRollout = env.PHONE_APPS
): boolean {
  return (
    clientShowsPhoneApps === true && !player.isGuest && phoneAppsCovers(player.isAdmin, rollout)
  );
}
