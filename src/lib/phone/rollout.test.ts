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
  it('needs both the switch and an app that can show them', () => {
    expect(writesPhoneApps(true, true, 'admins')).toBe(true);
    expect(writesPhoneApps(false, true, 'on')).toBe(true);
    // An app that can't show them is never written one, whatever the switch says.
    expect(writesPhoneApps(true, false, 'on')).toBe(false);
    expect(writesPhoneApps(true, undefined, 'on')).toBe(false);
    // And the switch off is off for every app.
    expect(writesPhoneApps(true, true, 'off')).toBe(false);
    expect(writesPhoneApps(false, true, 'admins')).toBe(false);
  });
});
