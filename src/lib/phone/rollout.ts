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

/** Whether this beat may be written as DMs: the switch covers the player, and their app can show them. */
export function writesPhoneApps(
  isAdmin: boolean,
  clientShowsPhoneApps: boolean | undefined,
  rollout: PhoneAppsRollout = env.PHONE_APPS
): boolean {
  return clientShowsPhoneApps === true && phoneAppsCovers(isAdmin, rollout);
}
