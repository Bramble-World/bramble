import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';

/**
 * Every integration is optional so the marketing site and the venture demo keep
 * building and running with no `.env` at all. Tighten a field to `.min(1)` (or
 * drop the `.optional()`) as soon as a surface actually depends on it — that
 * turns a runtime 500 into a build-time error.
 */
export const env = createEnv({
  /**
   * Server-side environment variables schema.
   * These are not exposed to the client.
   */
  server: {
    /**
     * Defaults to `production`, which is the only safe default rather than the
     * obvious one.
     *
     * `next dev` sets `development` itself and the test setup forces `test`, so
     * this default applies to exactly one case: a process started with NODE_ENV
     * unset — which is a standalone `node server.js` in a container. Defaulting
     * to `development` there would open `/lab`, whose only guard is this value,
     * as an unauthenticated and billed write surface. The Dockerfile pins
     * `production` as well; the default should not depend on it remembering to.
     */
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    DATABASE_URL: z.string().optional(),
    // Clerk. Optional so a bare checkout still builds; the auth service turns
    // "absent" into a 401 rather than letting Clerk throw a raw 500.
    CLERK_SECRET_KEY: z.string().startsWith('sk_').optional(),
    // PEM public key from the Clerk dashboard. When set, session JWTs are
    // verified in-process instead of fetching JWKS over the network per request.
    CLERK_JWT_KEY: z.string().optional(),
    // Svix signing secret for the Clerk webhook. Optional: without it the
    // webhook route rejects everything, which is the correct closed default.
    CLERK_WEBHOOK_SIGNING_SECRET: z.string().startsWith('whsec_').optional(),
    // HMAC key for persons.source_contact_ref. Optional like the rest so a bare
    // checkout builds, but hashing throws without it rather than silently
    // falling back to an unkeyed digest — see persons.contact.ts.
    CONTACT_HASH_SECRET: z.string().min(32).optional(),
    // OpenAI. Optional like the rest, so a bare checkout builds and CI runs with
    // no key at all — the generator falls back to a deterministic fake rather
    // than failing, which is what keeps the pipeline testable without spend.
    OPENAI_API_KEY: z.string().startsWith('sk-').optional(),
    // Forces the fake even when a key is present. For playing the loop end to
    // end without paying for it.
    BRAMBLE_AI_MODE: z.enum(['live', 'fake']).optional(),
    // Where transcripts wait, encrypted, between the import request and the
    // worker that reads them. Optional like the rest so a bare checkout builds;
    // the store throws a clear error rather than silently degrading, because the
    // degraded version of "hold this privately" is "hold this".
    REDIS_URL: z.string().optional(),
    /**
     * The master key that wraps every per-import data key, base64, 32 bytes.
     *
     * Deliberately a different secret from `REDIS_URL`: the whole point of
     * envelope encryption here is that Redis access alone reveals nothing, so a
     * key stored beside the credentials that reach it would buy nothing at all.
     */
    IMPORT_MASTER_KEY: z.string().optional(),
    /**
     * How many imports one worker process extracts at once.
     *
     * Each one is mostly waiting on a model call, so the ceiling is upstream
     * rate limits and the connection pool rather than CPU. Two is deliberately
     * timid: the account limit is three conversations ever, so queue depth comes
     * from many accounts arriving together, and that is answered better by
     * another replica than by one process holding more work it could lose.
     */
    IMPORT_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
    /**
     * How many worker lanes write pool stories from reborn answers. 0, the
     * default, writes none: answers still queue their stories, and they are
     * written once this is raised. The switch for turning the pool on, since
     * every story is two model calls.
     */
    POOL_WORKER_CONCURRENCY: z.coerce.number().int().min(0).max(8).default(0),
    /**
     * The iPhone beta's TestFlight public link (`https://testflight.apple.com/join/…`).
     *
     * Public: it is rendered as an href on the landing page. Still not
     * `NEXT_PUBLIC_`, so that it is read at request time rather than inlined at
     * build time — one image serves every environment, and a new link should only
     * have to change a variable. Unset means the page does not offer the iPhone app.
     */
    IOS_TESTFLIGHT_URL: z.url().optional(),
    /**
     * Bramble's App Store page (`https://apps.apple.com/…`), shown on an invite
     * link's page (`/invite/<code>`) as "get bramble on the app store". Public,
     * read per request like `IOS_TESTFLIGHT_URL`; unset hides the button.
     */
    IOS_APP_STORE_URL: z.url().optional(),
    /**
     * Bramble in ChatGPT (`/api/mcp`): the Clerk OAuth application's client id
     * that ChatGPT signs in with, made once in Clerk's dashboard with ChatGPT's
     * redirect URL. An OAuth token from any other client is refused, which is
     * what binds a token to this server. Unset means `/api/mcp` refuses everyone.
     * Not a secret: ChatGPT is a public client and uses PKCE, so the Clerk app
     * must be marked public (`chatgpt-plugin/mcp.json` says
     * `tokenEndpointAuthMethod: none`).
     */
    CHATGPT_OAUTH_CLIENT_ID: z.string().min(1).optional(),
    /**
     * Bramble in ChatGPT: the domain verification token OpenAI's plugin portal
     * shows when the app is submitted, served as-is at
     * `/.well-known/openai-apps-challenge`. Not a secret: it's public by design.
     * Unset means that path is a 404.
     */
    OPENAI_APPS_CHALLENGE: z.string().min(1).optional(),
    /**
     * PostHog, for server-side product events.
     *
     * Optional, and absent is the normal case: local development, the test
     * suites and CI all run without it and send nothing, because the analytics
     * module picks a no-op sink when there is no token. Nothing anywhere has to
     * remember to disable it.
     *
     * Deliberately not `NEXT_PUBLIC_` — this is the server's own client, separate
     * from the browser's `NEXT_PUBLIC_POSTHOG_KEY`. Server events exist because
     * they cannot be blocked by an ad blocker or a firewall and they happen at
     * the moment the thing happens.
     */
    POSTHOG_PROJECT_TOKEN: z.string().optional(),
    POSTHOG_HOST: z.url().optional(),
    /**
     * The iPhone's own PostHog project: where the server records what iPhone
     * requests do, beside the app's events. Unset, they share the project above.
     * `POSTHOG_IOS_PROJECT_ID` is its numeric id, needed to delete a person there.
     */
    POSTHOG_IOS_PROJECT_TOKEN: z.string().optional(),
    POSTHOG_IOS_PROJECT_ID: z.string().optional(),
    /**
     * Signs the tokens guests play with (HS256). At least 32 characters.
     *
     * Optional like the rest so a bare checkout builds, but guest creation fails
     * closed without it — an unsigned or weakly signed guest token would be a
     * way to act as any guest. Not shared with anything else: rotating it signs
     * every guest out, which costs them only their unsaved 7-day story.
     */
    GUEST_TOKEN_SECRET: z.string().min(32).optional(),
    /**
     * Whether creating a guest needs an App Attest attestation from the iPhone.
     *
     * Unset means 'required' wherever NODE_ENV is production — which is staging
     * and production, both of which run the production build — and 'off'
     * everywhere else, so local development and CI create guests with plain
     * requests. Set 'off' explicitly only to debug a deployed environment; it
     * opens guest creation to anything that can reach the API, rate-limited per
     * address only. See src/lib/services/guests/attestation.ts.
     */
    GUEST_ATTESTATION: z.enum(['required', 'off']).optional(),
    /**
     * Which App Attest environment attestations must come from. 'development'
     * accepts Xcode builds signed for development as well as production ones;
     * 'production' (the default) accepts only TestFlight and App Store builds.
     */
    APP_ATTEST_ENVIRONMENT: z.enum(['production', 'development']).default('production'),
    /**
     * Sign in with Apple, for revoking a player's Apple sign-in when they
     * delete their account (App Store guideline 5.1.1(v)).
     *
     * The iPhone signs in natively, so Clerk only ever sees Apple's identity
     * token and holds nothing that could be revoked. Instead the app re-signs
     * in with Apple to confirm the deletion and sends that authorization code;
     * the server trades it for a refresh token at Apple and revokes it at once.
     * Trading a code needs a client secret, which is a JWT signed with this key.
     *
     * Optional like the rest so a bare checkout builds. Without them, deleting
     * an account that has Apple on it fails closed — nothing is deleted —
     * rather than leaving Bramble connected to the player's Apple ID.
     */
    APPLE_TEAM_ID: z.string().optional(),
    APPLE_SIGN_IN_KEY_ID: z.string().optional(),
    /** The .p8 key's PEM, as Apple issues it. */
    APPLE_SIGN_IN_PRIVATE_KEY: z.string().optional(),
    /** The iPhone app's bundle id: native sign-in uses it as the client id. */
    APPLE_SIGN_IN_CLIENT_ID: z.string().default('com.brambleworld.BrambleMobile'),
    /**
     * Sending push notifications through Apple. A key with APNs enabled, from
     * Apple Developer → Keys, for team `APPLE_TEAM_ID`. Optional so a bare
     * checkout builds; without them nothing can be sent.
     */
    APNS_KEY_ID: z.string().optional(),
    /** The .p8 key's PEM, as Apple issues it. */
    APNS_PRIVATE_KEY: z.string().optional(),
    /** `true` lets the push sweep send. Anything else stops it, at the next run. */
    PUSH_ENABLED: z.string().optional(),
    /**
     * Who gets stories that pause for a reply in real time (pauses.ts):
     * `admins` (the default), `test` (half of players, by a hash of their id,
     * and every admin), `on` (everyone) or `off`.
     */
    PAUSES_ROLLOUT: z.enum(['admins', 'test', 'on', 'off']).default('admins'),
    /**
     * The wait is part of the story (pauses.ts, 2026-12-07): while a reply is
     * pending only the paused person goes quiet, and `POST .../turn` writes
     * the next beat as normal. `off` brings back the block (409
     * REPLY_PENDING, `waiting` on the session) until the reply is due.
     */
    PAUSE_STORY_GOES_ON: z.enum(['on', 'off']).default('on'),
    /**
     * Who gets the life screens: "who's in your life?" (GET /api/v1/people,
     * src/lib/services/life/your-people.service.ts), the people they've met
     * across their stories, and "your life" (GET /api/v1/me/life,
     * src/lib/services/life/your-life.service.ts), their own mood and social
     * standing, moved by the consequence step and read by the beat writer,
     * and a line per finished story. `admins` (the default), `on` (everyone)
     * or `off`, the kill switch: off, both responses say there is nothing to
     * show, no prompt carries the stats and the "your life" backfill does
     * nothing. Needs `LIFE_STATE` to cover the player too.
     */
    LIFE_SCREEN: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who gets life state recorded (src/lib/services/life): how each person in
     * a player's life sees them, kept across stories. `admins` (the default),
     * `on` (everyone) or `off`, the kill switch: off, the consequence step is
     * exactly what it was before life state existed.
     */
    LIFE_STATE: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who gets their main cast recast into their next story
     * (src/lib/services/life/recast.service.ts). `admins` (the default), `on`
     * (everyone) or `off`, the kill switch: off, the next story is copied as it
     * was before recasting existed. Needs `LIFE_STATE` to cover the player too,
     * or there is no cast to recast.
     */
    RECAST: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who has a same-name person with a compatible relationship treated as
     * one person (src/lib/services/life/merge-people.service.ts): a new story's
     * role is given the player's own person rather than a new one, and the
     * one-off merge-duplicate-people script merges the duplicates made before.
     * `admins` (the default), `on` (everyone) or `off`, the kill switch: off,
     * stories are copied exactly as before and the script merges nobody.
     * Needs `LIFE_STATE` to cover the player too.
     */
    MERGE_PEOPLE: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who gets their next story picked by the storyteller
     * (src/lib/services/life/storyteller.service.ts): a repair arc for someone
     * hurt, relief after a heavy story, a twist after a light one, and a
     * `teaser` on `next`. `admins` (the default), `on` (everyone) or `off`, the
     * kill switch: off, the next story is chosen exactly as before and `next`
     * has no teaser. Needs `LIFE_STATE` to cover the player too, since it reads
     * their standings; repair arcs need `RECAST` as well.
     */
    STORYTELLER: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who gets a choice's consequences worked out alongside the next beat
     * rather than after it (src/lib/services/generation/turns.service.ts,
     * `advanceSession`). `admins` (the default), `on` (everyone) or `off`, the
     * kill switch: off, they are settled after the beat, exactly as before.
     * The beat never waits for them either way.
     */
    SETTLE_ALONGSIDE: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who is shown how people see them (src/lib/services/life/on-screen.service.ts):
     * the standing bar on People and a person, and "will remember that" on a
     * beat. `admins` (the default), `on` (everyone) or `off`, the kill switch:
     * off, no response carries `standing` or `remembered`. Needs `LIFE_STATE`
     * to cover the player too, or there is nothing recorded to show.
     */
    STANDING_ON_SCREEN: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who may be written a beat that arrives as an email on the laptop or a
     * boarding pass by the passport, under rules that send a beat through the
     * phone or the desk whenever it plausibly can (src/lib/surfaces/receivable.ts).
     * `admins` (the default), `on` (everyone) or `off`, the kill switch: off,
     * the beat writer's rules and kinds are exactly what they were before.
     * Only an app that can show them is offered them
     * (`MIN_IOS_BUILD_FOR_MORE_SURFACES`), and never in the first story.
     */
    MORE_SURFACES: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * Who gets stories told in episodes (story-phase.ts): four of about five
     * beats, with a break between them. `admins` (the default), `on`
     * (everyone) or `off`, the kill switch. Read when a pool or ChatGPT story
     * starts, and kept on its playthrough, so a story never changes mid-way.
     */
    EPISODES: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * The first iPhone build whose first story is a season (story-phase.ts,
     * `clientPlaysFirstSeason`): episode 1 of the player's life, with a break
     * after its fifth beat, then episodes 2–4. Not a rollout switch: only a
     * build threshold, for the build that brings the first story's break card
     * (55 when unset: `MIN_IOS_BUILD_FOR_FIRST_SEASON` in client-version.ts). Below
     * it the first story is 5 beats with an ending.
     */
    MIN_IOS_BUILD_FOR_FIRST_SEASON: z.coerce.number().int().min(1).optional(),
    /**
     * Who gets phone apps (src/lib/phone): DMs written into their story, and
     * the phone's history at /api/v1/me/phone. `admins` (the default), `on`
     * (everyone) or `off`, the kill switch: off, the beat writer is exactly
     * what it was before phone apps and the phone's history is empty. Only an
     * app that can show them is written them (`MIN_IOS_BUILD_FOR_PHONE_APPS`).
     */
    PHONE_APPS: z.enum(['admins', 'on', 'off']).default('admins'),
    /**
     * The first iPhone build that shows the season swap: the player's own
     * story offered at an episode break (`episodeBreak.next`, next.service.ts).
     * A capability gate, not a feature switch: an older app is never offered
     * it, and plays on through the break as before. Default 55, the TestFlight
     * build that ships it; set it only if that build number changes.
     */
    MIN_IOS_BUILD_FOR_SEASON_SWAP: z.coerce.number().int().min(1).default(55),
    /**
     * PostHog's private API, for deleting a person and their events when their
     * account is deleted. A personal API key with `person:write` on this one
     * project, and the project's numeric id. The private API lives on the app
     * host (https://us.posthog.com), not the ingestion host in POSTHOG_HOST.
     *
     * Absent everywhere POSTHOG_PROJECT_TOKEN is: with no events sent there is
     * no person to delete. Set the token without these and account deletion
     * fails closed.
     */
    POSTHOG_PERSONAL_API_KEY: z.string().startsWith('phx_').optional(),
    POSTHOG_PROJECT_ID: z.string().optional(),
    POSTHOG_API_HOST: z.url().default('https://us.posthog.com'),
  },

  /**
   * Client-side environment variables schema.
   * Must be prefixed with NEXT_PUBLIC_.
   */
  client: {
    NEXT_PUBLIC_APP_URL: z.url().default('http://localhost:3000'),
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z.string().startsWith('pk_').optional(),
  },

  /**
   * Runtime environment variables.
   * These are validated at runtime on the client.
   */
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
    CLERK_JWT_KEY: process.env.CLERK_JWT_KEY,
    CLERK_WEBHOOK_SIGNING_SECRET: process.env.CLERK_WEBHOOK_SIGNING_SECRET,
    CONTACT_HASH_SECRET: process.env.CONTACT_HASH_SECRET,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    BRAMBLE_AI_MODE: process.env.BRAMBLE_AI_MODE,
    REDIS_URL: process.env.REDIS_URL,
    IMPORT_MASTER_KEY: process.env.IMPORT_MASTER_KEY,
    IMPORT_WORKER_CONCURRENCY: process.env.IMPORT_WORKER_CONCURRENCY,
    POOL_WORKER_CONCURRENCY: process.env.POOL_WORKER_CONCURRENCY,
    IOS_TESTFLIGHT_URL: process.env.IOS_TESTFLIGHT_URL,
    IOS_APP_STORE_URL: process.env.IOS_APP_STORE_URL,
    CHATGPT_OAUTH_CLIENT_ID: process.env.CHATGPT_OAUTH_CLIENT_ID,
    OPENAI_APPS_CHALLENGE: process.env.OPENAI_APPS_CHALLENGE,
    POSTHOG_PROJECT_TOKEN: process.env.POSTHOG_PROJECT_TOKEN,
    POSTHOG_IOS_PROJECT_TOKEN: process.env.POSTHOG_IOS_PROJECT_TOKEN,
    POSTHOG_IOS_PROJECT_ID: process.env.POSTHOG_IOS_PROJECT_ID,
    POSTHOG_HOST: process.env.POSTHOG_HOST,
    GUEST_TOKEN_SECRET: process.env.GUEST_TOKEN_SECRET,
    GUEST_ATTESTATION: process.env.GUEST_ATTESTATION,
    APP_ATTEST_ENVIRONMENT: process.env.APP_ATTEST_ENVIRONMENT,
    APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
    APPLE_SIGN_IN_KEY_ID: process.env.APPLE_SIGN_IN_KEY_ID,
    APPLE_SIGN_IN_PRIVATE_KEY: process.env.APPLE_SIGN_IN_PRIVATE_KEY,
    APPLE_SIGN_IN_CLIENT_ID: process.env.APPLE_SIGN_IN_CLIENT_ID,
    APNS_KEY_ID: process.env.APNS_KEY_ID,
    APNS_PRIVATE_KEY: process.env.APNS_PRIVATE_KEY,
    PUSH_ENABLED: process.env.PUSH_ENABLED,
    PAUSES_ROLLOUT: process.env.PAUSES_ROLLOUT,
    PAUSE_STORY_GOES_ON: process.env.PAUSE_STORY_GOES_ON,
    LIFE_STATE: process.env.LIFE_STATE,
    RECAST: process.env.RECAST,
    MERGE_PEOPLE: process.env.MERGE_PEOPLE,
    STORYTELLER: process.env.STORYTELLER,
    SETTLE_ALONGSIDE: process.env.SETTLE_ALONGSIDE,
    STANDING_ON_SCREEN: process.env.STANDING_ON_SCREEN,
    MORE_SURFACES: process.env.MORE_SURFACES,
    LIFE_SCREEN: process.env.LIFE_SCREEN,
    EPISODES: process.env.EPISODES,
    MIN_IOS_BUILD_FOR_FIRST_SEASON: process.env.MIN_IOS_BUILD_FOR_FIRST_SEASON,
    PHONE_APPS: process.env.PHONE_APPS,
    MIN_IOS_BUILD_FOR_SEASON_SWAP: process.env.MIN_IOS_BUILD_FOR_SEASON_SWAP,
    POSTHOG_PERSONAL_API_KEY: process.env.POSTHOG_PERSONAL_API_KEY,
    POSTHOG_PROJECT_ID: process.env.POSTHOG_PROJECT_ID,
    POSTHOG_API_HOST: process.env.POSTHOG_API_HOST,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  },

  /**
   * Skip validation in certain environments.
   */
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,

  /**
   * Treat empty strings as undefined.
   */
  emptyStringAsUndefined: true,
});
