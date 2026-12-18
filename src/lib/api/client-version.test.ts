import { describe, expect, it, vi } from 'vitest';
import {
  clientPlaysFirstSeason,
  CLIENT_HEADER,
  clientShowsEndings,
  clientShowsMoreSurfaces,
  clientShowsPauses,
  clientShowsPhoneApps,
  MIN_IOS_BUILD_FOR_PHONE_APPS,
  MIN_IOS_BUILD_FOR_EPISODES,
  clientShowsEpisodes,
  MIN_IOS_BUILD_FOR_MORE_SURFACES,
  parseClientHeader,
  clientTypesReplies,
  MIN_IOS_BUILD_FOR_TYPED_REPLIES,
  MIN_IOS_BUILD_FOR_LIVES,
  assertClientPlaysLives,
  clientPlaysLives,
} from './client-version';

/**
 * The version gate.
 *
 * Most of these assert that something is *let through*, which is the half that
 * matters: a gate that refuses what it does not recognise takes the product off
 * the air to enforce a version policy.
 */
describe('reading the header', () => {
  it('reads the shape the Mac sends', () => {
    expect(parseClientHeader('macos/1.2 (57)')).toStrictEqual({
      platform: 'macos',
      version: '1.2',
      build: 57,
    });
  });

  it.each([
    ['extra spacing', 'macos/1.2   (57)  '],
    ['an odd case', 'MacOS/1.2 (57)'],
    ['a long version', 'macos/1.2.3-beta.4 (57)'],
  ])('reads %s', (_label, header) => {
    expect(parseClientHeader(header)).toMatchObject({ platform: 'macos', build: 57 });
  });

  /**
   * Null is the ordinary answer, not a failure: the web app sends nothing, curl
   * sends nothing, and a Mac build from before the header existed sends nothing.
   */
  it.each([
    ['nothing at all', null],
    ['an empty string', ''],
    ['no build number', 'macos/1.2'],
    ['a non-numeric build', 'macos/1.2 (beta)'],
    ['a bare version', '1.2 (57)'],
    ['something else entirely', 'Mozilla/5.0 (Macintosh)'],
    ['a build that is not an integer', 'macos/1.2 (5.7)'],
  ])('returns null for %s', (_label, header) => {
    expect(parseClientHeader(header)).toBeNull();
  });

  // Another platform is not something this minimum has an opinion about.
  it('reads a platform it does not gate', () => {
    expect(parseClientHeader('ios/3.0 (12)')).toMatchObject({ platform: 'ios', build: 12 });
  });
});

describe('the gate', () => {
  const request = (header?: string) =>
    new Request('http://api.test/api/v1/world', {
      headers: header ? { [CLIENT_HEADER]: header } : {},
    });

  /** Bramble for Mac has ended: whatever the build, the Mac is refused. */
  it.each(['macos/1.0 (11)', 'macos/0.1 (1)', 'macos/9.9 (999)'])('refuses %s', async (header) => {
    const { assertClientSupported } = await import('./client-version');

    expect(() => assertClientSupported(request(header))).toThrow(/too old/i);
  });

  it.each([
    ['no header', undefined],
    ['an unparseable header', 'something-else'],
    ['a build number it cannot read', 'macos/1.2 (beta)'],
    ['the iPhone', 'ios/1.1 (35)'],
  ])('serves a request with %s', async (_label, header) => {
    const { assertClientSupported } = await import('./client-version');

    expect(() => assertClientSupported(request(header))).not.toThrow();
  });
});

describe('the refusal itself', () => {
  it('is a 426 in the standard envelope', async () => {
    const { assertClientSupported } = await import('./client-version');
    const { handleError } = await import('@/lib/utils/api.handler-errors');

    let response: Response | undefined;
    try {
      assertClientSupported(
        new Request('http://api.test/api/v1/world', { headers: { [CLIENT_HEADER]: 'macos/1 (1)' } })
      );
    } catch (error) {
      response = handleError(error);
    }

    expect(response!.status).toBe(426);
    await expect(response!.json()).resolves.toStrictEqual({
      error: {
        code: 'CLIENT_TOO_OLD',
        message: 'This version of Bramble is too old. Please update.',
      },
    });
  });
});

describe('clientShowsEndings', () => {
  const from = (header?: string) =>
    new Request('http://api.test/api/v1/sessions/x/turn', {
      headers: header ? { [CLIENT_HEADER]: header } : {},
    });

  it('keeps stories open on the Mac, which cannot show an ending', () => {
    expect(clientShowsEndings(from('macos/1.0 (11)'))).toBe(false);
  });

  it('ends stories everywhere else, including a client that does not say', () => {
    expect(clientShowsEndings(from('ios/1.2 (40)'))).toBe(true);
    expect(clientShowsEndings(from())).toBe(true);
    expect(clientShowsEndings(from('not a header'))).toBe(true);
  });
});

describe('clientShowsPauses', () => {
  const from = (header?: string) =>
    new Request('https://api.test/x', header ? { headers: { [CLIENT_HEADER]: header } } : {});

  it('is iOS build 40 and later only', () => {
    expect(clientShowsPauses(from('ios/1.1 (40)'))).toBe(true);
    expect(clientShowsPauses(from('ios/1.2 (51)'))).toBe(true);
    expect(clientShowsPauses(from('ios/1.1 (39)'))).toBe(false);
    expect(clientShowsPauses(from('macos/1.1 (99)'))).toBe(false);
  });

  // Without a header nothing says the app can show it, so it never pauses.
  it('is false with no header or a broken one', () => {
    expect(clientShowsPauses(from())).toBe(false);
    expect(clientShowsPauses(from('not a header'))).toBe(false);
  });
});

describe('clientShowsMoreSurfaces', () => {
  const from = (header?: string) =>
    new Request('https://api.test/x', header ? { headers: { [CLIENT_HEADER]: header } } : {});

  // Every iPhone build has the desk's email and boarding pass close-ups
  // (iOS #17, before TestFlight build 1), so the gate is the platform.
  it('is every iPhone build from the first', () => {
    expect(MIN_IOS_BUILD_FOR_MORE_SURFACES).toBe(1);
    expect(clientShowsMoreSurfaces(from('ios/0.1 (1)'))).toBe(true);
    expect(clientShowsMoreSurfaces(from('ios/1.2 (88)'))).toBe(true);
  });

  it('is never the Mac, nor a build before the first', () => {
    expect(clientShowsMoreSurfaces(from('macos/1.0 (11)'))).toBe(false);
    expect(clientShowsMoreSurfaces(from('macos/9.9 (999)'))).toBe(false);
    expect(clientShowsMoreSurfaces(from('ios/0.0 (0)'))).toBe(false);
  });

  // Nothing says the app can show them, so it is never written them.
  it('is false with no header or a broken one', () => {
    expect(clientShowsMoreSurfaces(from())).toBe(false);
    expect(clientShowsMoreSurfaces(from('not a header'))).toBe(false);
  });
});

describe('clientShowsPhoneApps', () => {
  const from = (header?: string) =>
    new Request('https://api.test/x', header ? { headers: { [CLIENT_HEADER]: header } } : {});
  const build = MIN_IOS_BUILD_FOR_PHONE_APPS;

  it('is the iPhone build that ships the phone, and later, only', () => {
    expect(build).toBeGreaterThan(48); // the newest TestFlight build when this was written
    expect(clientShowsPhoneApps(from(`ios/1.2 (${build})`))).toBe(true);
    expect(clientShowsPhoneApps(from(`ios/1.3 (${build + 10})`))).toBe(true);
    expect(clientShowsPhoneApps(from(`ios/1.2 (${build - 1})`))).toBe(false);
    expect(clientShowsPhoneApps(from('ios/1.1 (48)'))).toBe(false);
    expect(clientShowsPhoneApps(from(`macos/1.1 (${build + 100})`))).toBe(false);
  });

  // No header, no phone apps: the web, curl and anything unrecognised get texts.
  it('is false with no header or a broken one', () => {
    expect(clientShowsPhoneApps(from())).toBe(false);
    expect(clientShowsPhoneApps(from('not a header'))).toBe(false);
  });
});

describe('clientShowsEpisodes', () => {
  const from = (header?: string) =>
    new Request('https://api.test/x', header ? { headers: { [CLIENT_HEADER]: header } } : {});

  it('is build 49, the first with the episode card, and later, only', () => {
    expect(MIN_IOS_BUILD_FOR_EPISODES).toBe(49);
    expect(clientShowsEpisodes(from('ios/1.2 (49)'))).toBe(true);
    expect(clientShowsEpisodes(from('ios/1.3 (60)'))).toBe(true);
    expect(clientShowsEpisodes(from('ios/1.2 (48)'))).toBe(false);
    expect(clientShowsEpisodes(from('ios/1.1 (40)'))).toBe(false);
    expect(clientShowsEpisodes(from('macos/1.1 (149)'))).toBe(false);
  });

  // Nothing says the app can show a break, so it never gets one.
  it('is false with no header or a broken one', () => {
    expect(clientShowsEpisodes(from())).toBe(false);
    expect(clientShowsEpisodes(from('not a header'))).toBe(false);
  });
});

describe('clientPlaysFirstSeason', () => {
  const asking = (header?: string) =>
    new Request('http://x', header ? { headers: { 'X-Bramble-Client': header } } : {});

  it('is the first season from the build gate on, 55 by default', () => {
    expect(clientPlaysFirstSeason(asking('ios/1.2 (55)'))).toBe(true);
    expect(clientPlaysFirstSeason(asking('ios/1.2 (60)'))).toBe(true);
    expect(clientPlaysFirstSeason(asking('ios/1.2 (54)'))).toBe(false);
    expect(clientPlaysFirstSeason(asking())).toBe(false);
    expect(clientPlaysFirstSeason(asking('macos/1.0 (99)'))).toBe(false);
    expect(clientPlaysFirstSeason(asking('ios/1.2 (54)'), 50)).toBe(true);
  });
});

describe('clientTypesReplies', () => {
  const from = (header?: string) =>
    new Request('https://api.test/x', header ? { headers: { [CLIENT_HEADER]: header } } : {});
  const build = MIN_IOS_BUILD_FOR_TYPED_REPLIES;

  it('is the iPhone build that ships typing, and later, only', () => {
    expect(build).toBeGreaterThan(57); // the newest TestFlight build when this was written
    expect(clientTypesReplies(from(`ios/1.2 (${build})`))).toBe(true);
    expect(clientTypesReplies(from(`ios/1.2 (${build + 10})`))).toBe(true);
    expect(clientTypesReplies(from(`ios/1.2 (${build - 1})`))).toBe(false);
    expect(clientTypesReplies(from(`macos/1.1 (${build + 100})`))).toBe(false);
    expect(clientTypesReplies(from())).toBe(false);
  });
});

describe('clientPlaysLives', () => {
  const from = (header?: string) =>
    new Request('https://api.test/x', header ? { headers: { [CLIENT_HEADER]: header } } : {});
  const build = MIN_IOS_BUILD_FOR_LIVES;

  it('is above every build out now, so no shipped app is given a life', () => {
    // 61 is in App Review and 59 to 61 are on phones (2026-12-18).
    expect(build).toBeGreaterThan(61);
    for (const shipped of [49, 55, 58, 59, 60, 61]) {
      expect(clientPlaysLives(from(`ios/1.3 (${shipped})`))).toBe(false);
    }
  });

  it('is the iPhone build that plays lives, and later, only', () => {
    expect(clientPlaysLives(from(`ios/2.0 (${build})`))).toBe(true);
    expect(clientPlaysLives(from(`ios/2.0 (${build + 10})`))).toBe(true);
    expect(clientPlaysLives(from(`ios/2.0 (${build - 1})`))).toBe(false);
    expect(clientPlaysLives(from(`macos/1.1 (${build + 100})`))).toBe(false);
    expect(clientPlaysLives(from())).toBe(false);
  });

  it('refuses a life route to anything else with a 404, as if it were not there', () => {
    expect(() => assertClientPlaysLives(from(`ios/2.0 (${build})`))).not.toThrow();
    for (const other of [`ios/1.3 (${build - 1})`, undefined]) {
      expect(() => assertClientPlaysLives(from(other))).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND', statusCode: 404 })
      );
    }
  });
});
