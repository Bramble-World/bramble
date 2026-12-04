import { describe, expect, it } from 'vitest';
import { phoneAppsCovers, writesPhoneApps } from './rollout';

describe('PHONE_APPS', () => {
  it('covers admins by default, everyone when on, and nobody when off', () => {
    expect(phoneAppsCovers(true, 'admins')).toBe(true);
    expect(phoneAppsCovers(false, 'admins')).toBe(false);
    expect(phoneAppsCovers(false, 'on')).toBe(true);
    expect(phoneAppsCovers(true, 'off')).toBe(false);
  });
});

describe('whether a beat may be DMs', () => {
  const admin = { isAdmin: true, isGuest: false };
  const player = { isAdmin: false, isGuest: false };
  const guest = { isAdmin: false, isGuest: true };

  it('needs both the switch and an app that can show them', () => {
    expect(writesPhoneApps(admin, true, 'admins')).toBe(true);
    expect(writesPhoneApps(player, true, 'on')).toBe(true);
    // An app that can't show them is never written one, whatever the switch says.
    expect(writesPhoneApps(admin, false, 'on')).toBe(false);
    expect(writesPhoneApps(admin, undefined, 'on')).toBe(false);
    // And the switch off is off for every app.
    expect(writesPhoneApps(admin, true, 'off')).toBe(false);
    expect(writesPhoneApps(player, true, 'admins')).toBe(false);
  });

  it('is never a guest’s', () => {
    expect(writesPhoneApps(guest, true, 'on')).toBe(false);
  });
});
