import { env } from '@/env';
import { ClientTooOldError, NotFoundError } from '@/lib/utils/errors';

/**
 * Which clients are served.
 *
 * The Mac sent `X-Bramble-Client: macos/<version> (<build>)` (for example
 * `macos/1.0 (11)`) and the iPhone sends `ios/…`. Bramble for Mac has ended, so
 * every Mac build is refused with a 426, which its "time to update" screen
 * answers by installing the last Mac build, which says the app has ended.
 *
 * **Everything unrecognised is let through.** The web app sends no such header,
 * nor does curl, and a gate that refused them would take the product off the
 * air.
 */

/** `macos/1.2 (57)` — platform, version, build. Whitespace is tolerated. */
const HEADER = /^([a-z]+)\/(\S+)\s*\((\d+)\)\s*$/i;

export const CLIENT_HEADER = 'x-bramble-client';

export type ClientIdentity = {
  platform: string;
  version: string;
  build: number;
};

/**
 * Reads the header, or returns null for anything it does not recognise.
 *
 * Null is not an error here — it is the ordinary answer for every caller that is
 * not the Mac app. See the module comment.
 */
export function parseClientHeader(value: string | null): ClientIdentity | null {
  if (!value) return null;

  const match = HEADER.exec(value.trim());
  if (!match) return null;

  const build = Number(match[3]);
  // The regex already guarantees digits, so this only catches a number too large
  // to be exact — at which point it is certainly not below any minimum.
  if (!Number.isSafeInteger(build)) return null;

  return { platform: match[1].toLowerCase(), version: match[2], build };
}

/**
 * Throws when this request comes from a macOS build we no longer serve.
 *
 * Checked before authentication, deliberately. An old client with an expired
 * token should be told to update rather than to sign in — the update is the
 * thing that will actually help, and the sign-in would not fix it. It also
 * avoids an identity-provider round trip for a request that cannot be served.
 *
 * Health is not exempted here by path, because it does not pass through this
 * function at all: `/api/health` is hand-written and does not use `withUser`. An
 * uptime check is therefore unaffected by construction rather than by a rule
 * someone has to remember to keep in step.
 */
export function assertClientSupported(request: Request): void {
  // Bramble for Mac has ended (2026-11-25, the user's call). Every Mac build
  // that talks to the API is refused: its "time to update" screen installs the
  // last Mac build from the update feed, which shows that the app has ended and
  // calls nothing. Only macOS is refused; anything else is served.
  if (parseClientHeader(request.headers.get(CLIENT_HEADER))?.platform === 'macos') {
    throw new ClientTooOldError();
  }
}

/**
 * Whether this client can show a story's ending.
 *
 * The Mac app cannot: it renders an ending as a beat with no buttons, and an
 * ended session as a state it doesn't recognise, and no Mac update is coming to
 * teach it. So stories played on the Mac stay endless while it winds down.
 * Anything else, including a request that doesn't say what it is, gets endings.
 */
/**
 * The first iPhone build that knows a reply can come later ("the story texts
 * you", iOS #68): older ones would show a pending reply as a failed beat, so
 * only this build and later may be given a pause, whatever the rollout says.
 */
export const MIN_IOS_BUILD_FOR_PAUSES = 40;

/** Whether the requesting app can show a pause (`MIN_IOS_BUILD_FOR_PAUSES`). */
export function clientShowsPauses(request: Request): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= MIN_IOS_BUILD_FOR_PAUSES;
}

/**
 * The first iPhone build that shows an `email` on the laptop and a
 * `boarding_pass` by the passport. Both were built against the proposed
 * shapes in the desk's close-ups (iOS #17, merged 2026-10-30), before the
 * first TestFlight build (1, 2026-10-31), so every iPhone build has them:
 * this is 1, and the gate is in effect "an iPhone, not the Mac or a request
 * that doesn't say". Below it, or anywhere else, a reader is never written
 * either kind, whatever `MORE_SURFACES` says.
 */
export const MIN_IOS_BUILD_FOR_MORE_SURFACES = 1;

/** Whether the requesting app can show an email and a boarding pass (`MIN_IOS_BUILD_FOR_MORE_SURFACES`). */
export function clientShowsMoreSurfaces(request: Request): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= MIN_IOS_BUILD_FOR_MORE_SURFACES;
}

/**
 * The first iPhone build that can show phone apps (DMs first, then the bank
 * and the calendar): an app built before them would get a surface type it
 * doesn't know. Below it a reader is never written a DM, whatever `PHONE_APPS`
 * says, and is sent any DM already written as texts. Raise or lower it to the
 * build that ships the phone, in the iOS PR that ships it.
 */
export const MIN_IOS_BUILD_FOR_PHONE_APPS = 49;

/** Whether the requesting app can show phone apps (`MIN_IOS_BUILD_FOR_PHONE_APPS`). */
export function clientShowsPhoneApps(request: Request): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= MIN_IOS_BUILD_FOR_PHONE_APPS;
}

/**
 * The first iPhone build that shows the break between two episodes (the
 * episode card): build 49, the first TestFlight build with it. An older app
 * asks for the next beat straight after an episode ends and plays on with no
 * break, so a story is told in episodes only when the request that starts it
 * comes from this build or later (`startsEpisodic`). A story already episodic
 * stays so, whatever app plays it later.
 */
export const MIN_IOS_BUILD_FOR_EPISODES = 49;

/** Whether the requesting app can show an episode break (`MIN_IOS_BUILD_FOR_EPISODES`). */
export function clientShowsEpisodes(request: Request): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= MIN_IOS_BUILD_FOR_EPISODES;
}

/**
 * The first iPhone build whose first story is a season: 55, the TestFlight
 * build that brings the first story's break card. The env
 * `MIN_IOS_BUILD_FOR_FIRST_SEASON` overrides it (a build threshold, not a
 * rollout switch), for when the build number moves.
 */
export const MIN_IOS_BUILD_FOR_FIRST_SEASON = 55;

/**
 * Whether the requesting app's first story is a season (story-phase.ts): iOS
 * build `MIN_IOS_BUILD_FOR_FIRST_SEASON` and later, the
 * build that shows the first story's break after its fifth beat. Read once,
 * when the guest's story is written (`createGuestStory`), and kept on its
 * playthrough (`storyline_sessions.episodic`), as `startsEpisodic` is. No
 * rollout switch: the user's call (2026-12-07) is that every app that can show
 * it gets it.
 */
export function clientPlaysFirstSeason(
  request: Request,
  minBuild: number = env.MIN_IOS_BUILD_FOR_FIRST_SEASON ?? MIN_IOS_BUILD_FOR_FIRST_SEASON
): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= minBuild;
}

/**
 * The first iPhone build offered its own story at an episode break: 55. The
 * env `MIN_IOS_BUILD_FOR_SEASON_SWAP` overrides it. Restated here because the
 * env schema's default never applies where validation is skipped (CI).
 */
export const MIN_IOS_BUILD_FOR_SEASON_SWAP = 55;

/**
 * Whether the requesting app shows the season swap: the player's own story
 * offered at an episode break (`episodeBreak.next`). iOS build
 * `MIN_IOS_BUILD_FOR_SEASON_SWAP` and later. A capability gate, not a switch:
 * an older app is never offered it and plays on.
 */
export function clientShowsSeasonSwap(
  request: Request,
  minBuild: number = env.MIN_IOS_BUILD_FOR_SEASON_SWAP ?? MIN_IOS_BUILD_FOR_SEASON_SWAP
): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= minBuild;
}

/**
 * The first iPhone build that can type its own reply in a texts or DM thread
 * (typed replies, iOS I1–I3): the compose bar, the care check for a reply
 * that needs it, and the line for one that can't be sent. 58 is the next
 * TestFlight build: the build number is the TestFlight workflow's run number,
 * and 57 (2026-12-10) is the latest, so no build out now has any of it. An
 * app that doesn't know `typable` ignores it, so this only says which apps
 * are told they may type. Raise it, in the iOS PR, if a build goes out with
 * the compose bar before the care check.
 */
export const MIN_IOS_BUILD_FOR_TYPED_REPLIES = 58;

/**
 * Whether the requesting app can type its own replies
 * (`MIN_IOS_BUILD_FOR_TYPED_REPLIES`). Only part of who may: never a guest
 * (`typable` in the API).
 */
export function clientTypesReplies(request: Request): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= MIN_IOS_BUILD_FOR_TYPED_REPLIES;
}

/**
 * Whether this reader may type their own replies, for `ClientSurfaces.typing`:
 * an account (never a guest) on an app that can (`clientTypesReplies`). One
 * rule for every route that returns a turn.
 */
export function readerTypesReplies(user: { isGuest: boolean }, request: Request): boolean {
  return !user.isGuest && clientTypesReplies(request);
}

/**
 * The first iPhone build that plays lives (the life game: a dealt life in
 * place of stories). **70 is a placeholder**: it is set to the real build
 * number when the life-game TestFlight build is cut, in the PR that cuts it.
 * The build number is the TestFlight workflow's run number and 61 is the
 * latest out (2026-12-18), so no build on any phone is at or above it, and
 * every build out now plays the story game exactly as before.
 */
export const MIN_IOS_BUILD_FOR_LIVES = 70;

/**
 * Whether the requesting app plays lives (`MIN_IOS_BUILD_FOR_LIVES`). By app
 * build, not by a switch (the product owner's call, 2026-12-18): a request
 * that doesn't say it is such an iPhone build, the web and curl included,
 * doesn't.
 */
export function clientPlaysLives(request: Request): boolean {
  const client = parseClientHeader(request.headers.get(CLIENT_HEADER));
  return client?.platform === 'ios' && client.build >= MIN_IOS_BUILD_FOR_LIVES;
}

/**
 * Refuses a life route to an app that doesn't play lives: 404 `NOT_FOUND`, as
 * for anything that isn't there for the caller. To an older build the life
 * routes don't exist, which is how it already treats them.
 */
export function assertClientPlaysLives(request: Request): void {
  if (!clientPlaysLives(request)) throw new NotFoundError('Life');
}

export function clientShowsEndings(request: Request): boolean {
  return parseClientHeader(request.headers.get(CLIENT_HEADER))?.platform !== 'macos';
}
