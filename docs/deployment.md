# Deploying the Bramble API

The backend runs on Porter (AWS EKS) as **one image started several ways**: the web
server, the import worker, and five scheduled sweeps. `porter.yaml` is the whole
deployment; this document is the part that cannot live in it, namely where each
secret comes from and which ones are needed before the image is even built.

|                    |                                                                      |
| ------------------ | -------------------------------------------------------------------- |
| **Porter project** | `19721` (`bramble`)                                                  |
| **Cluster**        | `6001` — `porter-bramble-spy-cat`, EKS, `us-east-1`                  |
| **Registry**       | `237162087904.dkr.ecr.us-east-1.amazonaws.com` — ECR, Porter-managed |
| **Image**          | `Dockerfile`, multi-stage, Node 22 Alpine, non-root, port 3000       |
| **Manifest**       | `porter.yaml`                                                        |
| **Env group**      | `bramble-prd`, filled from the Doppler `prd` config                  |
| **Domains**        | `api.brambleworld.com`, `www.brambleworld.com` (apex 301s to `www`)  |
| **Database**       | RDS Postgres 16, TLS verified against the bundled AWS CA             |
| **Cache**          | ElastiCache Redis, `rediss://`                                       |

## The four processes

| Process    | Command                                                         | Notes                                                                                            |
| ---------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Web        | `node server.js`                                                | 2–20 replicas, scaling at 70% CPU or 80% memory. Liveness `/api/health`, readiness `/api/ready`. |
| Worker     | `node dist/worker/import-worker.js`                             | 1 replica. No port — it polls the `imports` table.                                               |
| Migrations | `node dist/db/migrate.js`                                       | Porter `predeploy`. Non-zero exit blocks the release.                                            |
| Sweeps     | `node dist/sweeps/{arc,import,guest,push,ending,cast}-sweep.js` | Cron jobs: arc and guest hourly, import and push every ten minutes, ending and cast every five.  |

One image rather than four, so the worker cannot be running different code from
the server that queued its work. The worker and the sweeps are bundled with
esbuild into `dist/` (`scripts/build-server.mjs`) precisely so the runtime image
needs no dev dependencies: without that, running a `.ts` entrypoint would mean
shipping `tsx` and `typescript` to production so that four files can be read.

### There is no job queue

The `imports` row **is** the queue. A worker claims the oldest claimable row with
`UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`, which is what
lets replicas be added without them fighting over the head of the queue.

This is a privacy decision as much as an architectural one. A queue stores its
payloads, shows them in a dashboard and writes them to run logs — and the one
thing this system must not do is keep a transcript anywhere but the encrypted
Redis store it has a TTL on. Removing the broker removes a store.

Retries live on the row: `imports.attempts` (budget of 3) and
`imports.next_attempt_at` (backoff, 5s then 10s). Both are columns rather than
worker state because the attempt that gives up is rarely the attempt that
started.

## Build-time vs runtime

This distinction is the one that causes real confusion, so it is worth being
blunt about: **`NEXT_PUBLIC_*` values are compiled into the JavaScript.** Setting
them on a running container does nothing, because the code was already built
without them. They are Docker build arguments, and changing one means a rebuild.

### Build arguments

All optional. **A build with none of them set must succeed** — that is what lets
CI build this image with no secrets at all, which is the only way a broken
Dockerfile gets caught before a deploy.

| Build arg                           | Source                             | Purpose                                                                   |
| ----------------------------------- | ---------------------------------- | ------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_URL`               | — (`https://api.brambleworld.com`) | Absolute URLs in responses and emails.                                    |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk prod                         | Clerk's client key. Public by design.                                     |
| `NEXT_PUBLIC_SENTRY_DSN`            | Sentry                             | Enables Sentry. Also gates the build plugin — no DSN, no source-map step. |
| `NEXT_PUBLIC_POSTHOG_KEY`           | PostHog project token              | Enables the website's PostHog. Absent means the site sends nothing.       |
| `NEXT_PUBLIC_POSTHOG_HOST`          | PostHog region host                | Where the website sends events, e.g. `https://us.i.posthog.com`.          |

### Source maps are not uploaded from the image build

`SENTRY_AUTH_TOKEN` is **not** passed to the build, and the Dockerfile uses no
BuildKit features at all.

This started as a `RUN --mount=type=secret`, which is the right shape in
principle. Two things make it wrong here. Porter builds with the **legacy**
`docker build`, where `RUN --mount` is a syntax error rather than a no-op — the
first deploy failed with _"the --mount option requires BuildKit"_. And it would
not have worked even with BuildKit, because Porter withholds an application's
secrets from its build by design.

An `ARG` is worse than having no source maps: an `ARG` is recorded in the image's
build history and readable with `docker history` by anyone who can pull the image.

So Sentry still **reports** errors, because the DSN is a build argument — the
stack traces are just unsymbolicated. To fix that, upload from a separate CI step
with `sentry-cli` after the build, outside the image, or pass
`PORTER_SENTRY_AUTH_TOKEN` through the generated workflow (Porter forwards
variables prefixed `PORTER_`).

The same constraint is why the pnpm store has no `--mount=type=cache`. Layer
caching works everywhere, and CI caches through buildx (`cache-from: type=gha`).

## Runtime environment

Set on the `bramble-prd` environment group, which every process shares. Shared
rather than per-service on purpose: the worker and the web process need almost the
same set, and a variable that exists for one and not the other shows up as an
import failing in a way no request does.

Each row says which processes actually read it, so a variable can be removed with
confidence rather than left in place forever because nobody is sure.

### Required

| Variable                       | Read by                                          | Source                   | Purpose                                                                                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                 | all                                              | AWS RDS                  | Postgres. **Must end `?sslmode=require`** — see TLS below.                                                                                                                                                                         |
| `REDIS_URL`                    | web, worker, sweeps                              | AWS ElastiCache          | `rediss://…` Where encrypted transcripts wait between the import request and the worker.                                                                                                                                           |
| `IMPORT_MASTER_KEY`            | web, worker                                      | generated, Doppler `prd` | Base64, 32 bytes. Wraps every per-import data key. Deliberately a different secret from `REDIS_URL`: envelope encryption is pointless if the key sits beside the credentials that reach the ciphertext. `openssl rand -base64 32`. |
| `CONTACT_HASH_SECRET`          | web, worker                                      | generated, Doppler `prd` | ≥32 chars. HMAC key for `persons.source_contact_ref`. Hashing throws without it rather than falling back to an unkeyed digest. **Rotating it orphans every existing person row.**                                                  |
| `GUEST_TOKEN_SECRET`           | web                                              | generated, Doppler `prd` | ≥32 chars. Signs guest tokens (HS256). Without it guest creation fails closed and every guest token is a 401. Rotating it signs every guest out — they lose only their unsaved 7-day story. `openssl rand -base64 32`.             |
| `CLERK_SECRET_KEY`             | web                                              | Clerk prod               | `sk_live_…`. Verifies bearer tokens. Without it every request is a 401.                                                                                                                                                            |
| `CLERK_WEBHOOK_SIGNING_SECRET` | web                                              | Clerk prod → Webhooks    | `whsec_…`. Verifies the Clerk webhook. Without it the route rejects everything, which is the correct closed default. See _Clerk webhook_ below.                                                                                    |
| `OPENAI_API_KEY`               | web, worker, arc-sweep, ending-sweep, cast-sweep | OpenAI                   | `sk-…`. The model. Without it the generator falls back to a deterministic fake — which is worse than failing, because it is invisible.                                                                                             |
| `BRAMBLE_AI_MODE`              | web, worker, arc-sweep, ending-sweep, cast-sweep | set to `live`            | **Set this explicitly.** It forces the fake when set to `fake`; `live` in production states the intent rather than relying on a key being present.                                                                                 |

### Expected, with defaults worth setting explicitly

| Variable                    | Default                                            | Set to                                                       | Purpose                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                  | `production`                                       | `production`                                                 | Pinned in the Dockerfile too. Its only other job is gating `/lab`, which must never be reachable in production — hence the default.                                                                                                                                                                                                                                         |
| `IMPORT_WORKER_CONCURRENCY` | `2`                                                | leave unset                                                  | Imports extracted per worker at once. Queue depth is better answered with another replica than with one process holding more work it could lose.                                                                                                                                                                                                                            |
| `POOL_WORKER_CONCURRENCY`   | `0`                                                | `1` to turn the pool on (`8` in production since 2026-11-26) | Worker lanes writing pool stories from reborn answers, and players' stories from ChatGPT (two model calls each, three when a player's story is written again after the check). `0` writes none; answers still queue and are written once it is raised. Each lane logs `template_finished` with the outcome, `reason`, `qualityScore`, `writeMs`, `checkMs` and `rewritten`. |
| `GUEST_ATTESTATION`         | `required` under `NODE_ENV=production`, else `off` | leave unset                                                  | Whether `POST /api/v1/guests` needs an App Attest attestation. `off` opens guest creation to anything that can reach the API, limited only per address.                                                                                                                                                                                                                     |
| `APP_ATTEST_ENVIRONMENT`    | `production`                                       | `production`                                                 | Which App Attest environment is accepted. `development` also accepts Xcode-installed builds — for staging while testing from Xcode, never production.                                                                                                                                                                                                                       |

### Optional

| Variable                         | Read by                                                                                         | Source                      | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTHOG_PROJECT_TOKEN`          | web, worker                                                                                     | PostHog                     | Product analytics. Absent means analytics are off, which is a supported state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POSTHOG_IOS_PROJECT_TOKEN`      | web                                                                                             | PostHog → iOS project       | Where the server records what iPhone requests do. Unset, they share the main project. Public by design.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POSTHOG_IOS_PROJECT_ID`         | web                                                                                             | PostHog → iOS project       | Its numeric id. **Required with the token**: without it, account deletion fails closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POSTHOG_HOST`                   | web, worker                                                                                     | PostHog                     | Region host, e.g. `https://us.i.posthog.com`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POSTHOG_PERSONAL_API_KEY`       | web                                                                                             | PostHog → Personal API keys | `phx_…`, scoped to `person:write` on the main and iOS projects only. Deletes a person and their events when an account is deleted (`DELETE /api/v1/me`). **Required wherever `POSTHOG_PROJECT_TOKEN` is set**: without it, account deletion fails closed.                                                                                                                                                                                                                                                                                                  |
| `POSTHOG_PROJECT_ID`             | web                                                                                             | PostHog → Project settings  | The project's numeric id, for the same call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POSTHOG_API_HOST`               | web                                                                                             | PostHog                     | The private API's host. Defaults to `https://us.posthog.com` (not the `i.` ingestion host).                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `APPLE_TEAM_ID`                  | web                                                                                             | Apple Developer             | `K555FJZF47`. With the two below, signs the client secret for revoking Sign in with Apple when an account is deleted. **Required in production**: without them, deleting an account that has Apple on it fails closed.                                                                                                                                                                                                                                                                                                                                     |
| `APPLE_SIGN_IN_KEY_ID`           | web                                                                                             | Apple Developer → Keys      | The key id of a key with Sign in with Apple enabled, for the app id `com.brambleworld.BrambleMobile`.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `APPLE_SIGN_IN_PRIVATE_KEY`      | web                                                                                             | Apple Developer → Keys      | That key's `.p8`, PEM, multi-line (or one line with `\n`). A secret.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `APPLE_SIGN_IN_CLIENT_ID`        | web                                                                                             | —                           | Defaults to `com.brambleworld.BrambleMobile`, the client id a native sign-in uses. Leave unset.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `APNS_KEY_ID`                    | web                                                                                             | Apple Developer → Keys      | The key id of a key with Apple Push Notifications service enabled. With `APNS_PRIVATE_KEY` and `APPLE_TEAM_ID`, sends push notifications.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `APNS_PRIVATE_KEY`               | web                                                                                             | Apple Developer → Keys      | That key's `.p8`, PEM, multi-line (or one line with `\n`). A secret.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `PUSH_ENABLED`                   | worker                                                                                          | set by hand                 | `true` lets the push sweep send notifications. Anything else stops it at the next run, so it's also the off switch. Public.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `PAUSES_ROLLOUT`                 | web, worker                                                                                     | set by hand                 | Who gets stories that pause for a reply in real time: `admins` (the default), `test` (half of players and every admin), `on` (everyone) or `off`. Public.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PAUSE_STORY_GOES_ON`            | web, worker                                                                                     | set by hand                 | The wait is part of the story: while a reply is pending, `POST .../turn` writes the next beat as normal and nobody's blocked (`on`, the default). `off` brings back the block (409 `REPLY_PENDING`, `waiting` on the session) until the reply is due. Public.                                                                                                                                                                                                                                                                                              |
| `LIFE_SCREEN`                    | all services and jobs (the app-level `bramble-prd` group); read by web, worker and ending-sweep | set by hand                 | Who gets the life screens: "who's in your life?" (`GET /api/v1/people`, `src/lib/services/life/your-people.service.ts`) and "your life" (their own mood and social standing, moved by the consequence step and read by the beat writer; a line per finished story; `GET /api/v1/me/life`; `src/lib/services/life/your-life.service.ts`): `admins` (the default), `on` (everyone) or `off`, the kill switch (`life: null` on both, no prompt carries the stats, the "your life" backfill does nothing). Needs `LIFE_STATE` to cover the player too. Public. |
| `LIFE_STATE`                     | all services and jobs (the app-level `bramble-prd` group); read by web, worker and cast-sweep   | set by hand                 | Who gets life state recorded (how each person in a player's life sees them, across stories, and their cast tier): `admins` (the default), `on` (everyone) or `off`, the kill switch. Public.                                                                                                                                                                                                                                                                                                                                                               |
| `RECAST`                         | all services and jobs (the app-level `bramble-prd` group); read by web and worker               | set by hand                 | Who gets their main cast recast into their next story (`src/lib/services/life/recast.service.ts`): `admins` (the default), `on` (everyone) or `off`, the kill switch (the next story is copied as before). Needs `LIFE_STATE` to cover the player too. Public.                                                                                                                                                                                                                                                                                             |
| `MERGE_PEOPLE`                   | all services and jobs (the app-level `bramble-prd` group); read by web and worker               | set by hand                 | Who has a same-name person with a compatible relationship treated as one (`src/lib/services/life/merge-people.service.ts`): a new story's role reuses the player's own person, and `merge-duplicate-people` merges older duplicates. `admins` (the default), `on` (everyone) or `off`, the kill switch (stories are copied as before, the script merges nobody). Needs `LIFE_STATE` to cover the player too. Public.                                                                                                                                       |
| `STORYTELLER`                    | all services and jobs (the app-level `bramble-prd` group); read by web and worker               | set by hand                 | Who gets their next story picked by the storyteller (`src/lib/services/life/storyteller.service.ts`: repair arcs, tension then relief, and a `teaser` on `next`): `admins` (the default), `on` (everyone) or `off`, the kill switch (the next story is chosen exactly as before, with no teaser). Needs `LIFE_STATE` to cover the player too; repair arcs need `RECAST`. Public.                                                                                                                                                                           |
| `STANDING_ON_SCREEN`             | all services and jobs (the app-level `bramble-prd` group); read by web                          | set by hand                 | Who is shown how people see them (`standing` on People and a person, `remembered` on a beat; `src/lib/services/life/on-screen.service.ts`): `admins` (the default), `on` (everyone) or `off`, the kill switch (no response carries either). Needs `LIFE_STATE` to cover the player too. Public.                                                                                                                                                                                                                                                            |
| `SETTLE_ALONGSIDE`               | all services and jobs (the app-level `bramble-prd` group); read by web and worker (reply sweep) | set by hand                 | Who gets a choice's consequences worked out alongside the next beat rather than after it (`advanceSession`): `admins` (the default), `on` (everyone) or `off`, the kill switch (after the beat, as before). The beat never waits for them either way. Public.                                                                                                                                                                                                                                                                                              |
| `EPISODES`                       | all services and jobs (the app-level `bramble-prd` group); read by web                          | set by hand                 | Who gets pool and ChatGPT stories in four episodes with breaks (`story-phase.ts`): `admins` (default), `on` or `off`, the kill switch. Read when a story starts, so stories going keep their shape. Public.                                                                                                                                                                                                                                                                                                                                                |
| `MIN_IOS_BUILD_FOR_FIRST_SEASON` | all services and jobs (the app-level `bramble-prd` group); read by web                          | unset (55)                  | The first iPhone build whose first story is a season (`clientPlaysFirstSeason`, story-phase.ts): episode 1 of the player's life, five beats then a break, then episodes 2–4. A build threshold, not a rollout switch (the user's call: no switches); set only if build 55 isn't the one that ships the first story's break card. Read when a guest's story is written, so stories going keep their shape. Public.                                                                                                                                          |
| `MIN_IOS_BUILD_FOR_SEASON_SWAP`  | all services and jobs (the app-level `bramble-prd` group); read by web                          | set by hand (default 55)    | The first iOS build offered its own ChatGPT story at an episode break (the season swap, `next.service.ts`). A capability gate, not a feature switch: set it only if the build that ships it isn't 55. Public.                                                                                                                                                                                                                                                                                                                                              |
| `MORE_SURFACES`                  | all services and jobs (the app-level `bramble-prd` group); read by web                          | set by hand                 | Who may be written a beat as an email on the laptop or a boarding pass by the passport, under rules that send a beat through the phone or the desk whenever it plausibly can (`src/lib/surfaces/receivable.ts`): `admins` (the default), `on` (everyone) or `off`, the kill switch (the beat writer's rules and kinds exactly as before). Only an iOS app (`MIN_IOS_BUILD_FOR_MORE_SURFACES`), never the first story. `beat_played` records `surface` whatever it says. Public.                                                                            |
| `PHONE_APPS`                     | all services and jobs (the app-level `bramble-prd` group); read by web                          | set by hand                 | Who gets phone apps (`src/lib/phone`): DMs in their story, and the phone at `/api/v1/me/phone`: `admins` (the default), `on` or `off`, the kill switch. Only iOS build `MIN_IOS_BUILD_FOR_PHONE_APPS` and later is written a DM. Public.                                                                                                                                                                                                                                                                                                                   |
| `CLERK_JWT_KEY`                  | web                                                                                             | Clerk prod                  | PEM public key. Verifies session JWTs in-process instead of fetching JWKS per request. A latency optimisation, not a requirement.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `IOS_TESTFLIGHT_URL`             | web                                                                                             | App Store Connect           | The iPhone beta's TestFlight public link (`https://testflight.apple.com/join/…`, from the external testing group). Setting it **publishes the iPhone beta**: "get the iPhone beta" appears on the landing page. Read per request.                                                                                                                                                                                                                                                                                                                          |
| `IOS_APP_STORE_URL`              | web                                                                                             | App Store Connect           | Bramble's App Store page (`https://apps.apple.com/…`). Shown on an invite link's page (`/invite/<code>`) as "get bramble on the app store"; unset hides the button. Public, read per request.                                                                                                                                                                                                                                                                                                                                                              |
| `CHATGPT_OAUTH_CLIENT_ID`        | web                                                                                             | Clerk dashboard             | Bramble in ChatGPT: the client id of the Clerk OAuth application made for ChatGPT (Configure › OAuth applications, public client with PKCE, ChatGPT's redirect URL). Unset means `/api/mcp` refuses everyone. Not a secret. Also needs `POOL_WORKER_CONCURRENCY` ≥ 1, which writes these stories too.                                                                                                                                                                                                                                                      |
| `OPENAI_APPS_CHALLENGE`          | web                                                                                             | OpenAI plugin portal        | Bramble in ChatGPT: the domain verification token the portal shows on submission, served as plain text at `/.well-known/openai-apps-challenge` on api.brambleworld.com. Unset means a 404. Not a secret. The package uploaded to the portal is built from `chatgpt-plugin/` by `pnpm chatgpt:package`.                                                                                                                                                                                                                                                     |

### Never set in production

`DATABASE_CA_PATH` only needs setting for a Postgres that is not RDS. `LAB_*` and
the seed variables are development-only.

## DNS

The zone lives at **GoDaddy**, and stays there: it also carries the Microsoft 365
mail records for `@brambleworld.com` (`MX`, SPF, the `onmicrosoft.com`
verification `TXT`, `autodiscover`, and two `_domainkey` DKIM `CNAME`s). Moving
nameservers would mean recreating all six by hand, with broken mail as the
failure mode.

| Name  | Type               | Value                                                                           |
| ----- | ------------------ | ------------------------------------------------------------------------------- |
| `api` | `CNAME`            | `k8s-ingressn-ingressn-d73539d19a-79ad0aeb86bb7fa4.elb.us-east-1.amazonaws.com` |
| `www` | `CNAME`            | the same load balancer                                                          |
| `@`   | GoDaddy forwarding | `301` → `https://www.brambleworld.com`, no masking                              |

**Why the apex is a redirect and not a domain on the app.** The AWS ingress is a
load balancer with a hostname and no stable IP, so a domain reaches it by
`CNAME` — and `CNAME` is not allowed at a zone apex. The usual answer is an
`ALIAS`/`ANAME` record, which GoDaddy does not offer. Forwarding at the
registrar costs nothing and keeps the mail records untouched; the alternative is
moving the zone to Route 53 or Cloudflare, which is the thing to do if the apex
ever needs to serve rather than redirect.

Porter issues a Let's Encrypt certificate per domain over HTTP-01, which
validates against **authoritative** DNS. So a new domain is added to
`porter.yaml` and deployed _first_, then its record is pointed here: the
certificate is then issued within a minute or two of the DNS change, long before
resolver caches have finished moving traffic across.

## Postgres TLS

`DATABASE_URL` must carry `?sslmode=require`, and the certificate is **verified**:
the AWS RDS global CA bundle is vendored at `certs/rds-global-bundle.pem` and
copied into the image at `/etc/ssl/certs/rds-global-bundle.pem`.

The trap is worth stating precisely, because the obvious reading of it is wrong
and the wrong version fails at `predeploy`.

**`pg-connection-string` builds its own `ssl` config whenever the URL contains
`sslmode`** — or `sslrootcert`, `sslcert`, `sslkey` — and that _replaces_ any
`ssl` passed alongside the connection string. So this silently discards the CA:

```ts
// WRONG: the ca is thrown away, and the handshake fails with
// "unable to verify the first certificate".
drizzle({ connection: { connectionString: '…?sslmode=require', ssl: { ca } } });
```

Separately, libpq's `sslmode=require` means "encrypt, but do not check who you are
talking to" — an encrypted connection to anyone who can answer on the port — and
older `pg` implemented exactly that with `rejectUnauthorized: false`. Newer
versions are mid-migration toward libpq-compatible semantics and warn about every
mode but `verify-full`.

`src/db/ssl.ts` therefore does neither. `postgresConnection(url)` **strips the ssl
parameters out of the URL** and returns the config itself, so the driver gets a
plain URL and an explicit `ssl` object — the one shape whose behaviour does not
change between versions:

```ts
const connection = postgresConnection(env.DATABASE_URL ?? placeholder);
export const db = drizzle({ connection, relations });
```

It **throws rather than falling back** when the CA cannot be read. A process that
will not start is the right answer to being unable to verify the database it is
about to talk to; the tempting fallback would turn a missing file into a silently
unverified production database.

Verified against a real TLS Postgres (pg 8.23.0, pg-connection-string 2.14.0),
with the second case proving verification is actually active rather than cosmetic:

|                                                               |                                             |
| ------------------------------------------------------------- | ------------------------------------------- |
| correct CA                                                    | connects, TLS 1.3, `pg_stat_ssl.ssl = true` |
| **wrong CA** (the real RDS bundle against a different server) | **rejected**                                |
| CA file missing                                               | refuses before opening a socket             |
| `sslmode=disable`                                             | plaintext, for a local database             |

The bundle is vendored rather than fetched during the build so that neither a
build nor a CI run depends on `truststore.pki.rds.amazonaws.com` being reachable.
Its roots run to 2061; refreshing it is a commit:

```bash
curl -fsS -o certs/rds-global-bundle.pem \
  https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
```

`DATABASE_CA_PATH` overrides the path for a Postgres that is not on RDS. An empty
value falls back to the bundled path, since a blank variable is what a templated
env group produces rather than a request to read `''`.

## Redis

ElastiCache with in-transit encryption, so `rediss://`. ioredis turns the scheme
into TLS against the system trust store, which is correct here because ElastiCache
certificates come from a public CA — unlike RDS, which is why only Postgres needs
a bundle.

The client (`src/lib/redis/client.ts`) reconnects indefinitely with a two-second
ceiling, rather than ioredis's default of giving up after twenty attempts. A
client that has given up never comes back, so every import after a failover would
fail on a dead connection until the process was restarted. `READONLY` triggers a
reconnect, since that is the first sign ElastiCache has promoted a replica.

Non-cluster mode is assumed — one primary endpoint. Cluster mode would need
`Redis.Cluster`.

## Clerk webhook

Point the Clerk **production** instance at:

```
https://api.brambleworld.com/api/webhooks/clerk
```

Copy the generated signing secret into `CLERK_WEBHOOK_SIGNING_SECRET`. The route
verifies every delivery and rejects unsigned requests, so an absent secret means
nothing gets through — closed by default, and silent. If user records stop
appearing, check this first.

Subscribe the endpoint to **`user.created`, `user.updated` and `user.deleted`**
(Webhooks › the endpoint › Subscribed events). `user.updated` is what carries an
admin role in or out, and a changed email address.

## Making someone an admin

An admin (someone on the team) has unlimited energy and sends no analytics;
everything else, including ChatGPT's stories a day, is as for any player.

1. In the Clerk **production** dashboard: Users › the user › Metadata ›
   **Public** › set `{ "role": "admin" }` and save.
2. Clerk sends `user.updated`, and the webhook sets `users.role = 'admin'`. The
   app sees it on its next `GET /api/me` (`isAdmin: true`).

To make them a player again, remove `role` from the public metadata (any other
value counts as player too). Public metadata, because only the dashboard and the
backend can write it: a player can't make themself an admin.

If it doesn't take, check the webhook is subscribed to `user.updated` and that
the delivery succeeded (Webhooks › the endpoint › Message attempts); saving the
metadata again re-sends it. Someone who first signs in after being marked gets
the role when their account is made, from the same metadata.

## Reviewing reported stories

Players can report a story from the app (App Store guideline 1.2). A report
changes nothing by itself: each one raises a **Sentry warning** (`A player
reported a story`, tag `flow:story_report`, one issue per report) so whoever is
on the Sentry project hears about it, and the team reviews it. Aim to look within
a day.

```bash
porter app run bramble -- node dist/scripts/review-reports.js list
porter app run bramble -- node dist/scripts/review-reports.js show <reportId>
porter app run bramble -- node dist/scripts/review-reports.js keep <reportId>
porter app run bramble -- node dist/scripts/review-reports.js pull <reportId>
porter app run bramble -- node dist/scripts/review-reports.js restore <templateId>
```

- `show` prints the reported story as the reporter saw it, the reported beat
  marked. It's the one place the team reads a player's story, because that player
  asked us to. Don't paste it anywhere else.
- `pull` takes the story's pool template out of the pool (`rejected`, reason
  `reported`) and closes every open report on it. Players already in it keep their
  copy. A pulled seed stays pulled on redeploy until `restore`.
- A story not from the pool (the scripted first story) can't be pulled; fix the
  prompt or the script, then `keep`.
- Make sure the Sentry project's alert rule mails on a new issue (the default).

## Playing a story through, to judge the writing and the wait

There's no staging, so the real model is tried in production, on a throwaway
account that plays one of the team's seed stories (never a player's) and is
deleted when it's done:

```bash
porter app run bramble -- node dist/scripts/play-through.js            # 10 beats, both orders
porter app run bramble -- node dist/scripts/play-through.js 12 after the-leak
```

It prints every beat, the choice it picked, how long the wait was, and each
model call's time and tokens (input, cached, output, thinking). `both` plays the
same story with consequences settled after each beat (the new order) and before
it (the old one), then compares the median waits. Each run costs real model
calls: about two per beat, per order.

## Deleting an account on request

The privacy policy (`/privacy`) promises that emailing great@brambleworld.com
deletes an account and all its data **within 30 days**. Two ways, both complete:

- **Delete the user in the Clerk dashboard.** Clerk's `user.deleted` webhook
  then deletes their PostHog person and every row they own, as the app's own
  deletion does (`deleteAccountRemovedFromClerk` in
  `src/lib/services/users/account-deletion.ts`). If PostHog fails, the webhook
  answers 5xx and Clerk delivers it again. It can't revoke Sign in with Apple:
  that needs a fresh Apple sign-in, which only the app can get.
- **Run the script** inside the cluster, where the database is, when you only
  have an email:

```sh
# Check the request came from the account's own email address first.
porter app run bramble -- node dist/scripts/delete-account.js someone@example.com            # dry run
porter app run bramble -- node dist/scripts/delete-account.js someone@example.com --confirm
```

It deletes the user rows (everything they own cascades;
`purge.integration.test.ts` checks every table) and then the Clerk accounts
with that email. Then, by hand, delete the PostHog persons whose ids it prints
(People → the id → Delete person and data), and reply to confirm.

## Starting over on an admin account

`reset-play` wipes an **admin** account's play and keeps the account, so the
team can judge the game on their own account as a new player would. It refuses
any account that isn't an admin (`users.role`, copied from Clerk's public
metadata).

```sh
porter app run bramble -- node dist/scripts/reset-play.js someone@brambleworld.com --dry-run
porter app run bramble -- node dist/scripts/reset-play.js someone@brambleworld.com --confirm
```

Without `--confirm` (or with `--dry-run`) it does every delete in one
transaction and rolls it back, printing the rows per table it would delete. It
prints counts and the account id only.

- **Goes:** every storyline and playthrough (beats, surfaces, choices, endings,
  episodes, pauses, held pushes, the morning text), everyone met in them with
  their standings, facts, relationships and motifs, soon's plans, the player's
  canon and "your life", their ChatGPT stories and what ChatGPT sent, their
  side of any story for two, their reports, the record of pushes sent, and Mac
  imports (with any transcript still in Redis). The phone's DMs, texts, tab and
  post are read from the beats, so they go with them.
- **Stays:** the `users` row (Clerk identity, role, preferences, usage and
  notification switches, time zone), registered devices, invites, reborn
  answers and the pool stories written from them (other players play those),
  and the player's own person with its name and pronouns.
- **A story for two** carries on for the other player exactly as if this
  account had been deleted: this player's character there is renamed
  (`forgetDuetPartner`) and the pair no longer names this account.
- PostHog events are left alone. Nothing new is collected, so `/privacy` is
  unchanged.

The account then has no story (`current` is null on `GET /api/v1/world`), and
the desk has nothing lit. To start as a new player: delete and reinstall the
app (its per-install flags, such as the first-session guidance and the ChatGPT
asks, live on the phone), play the first screen as a guest, and sign in at the
save sheet: the guest's first story moves into the account (`claimGuest`), and
the account's pronouns win over the guest's.

`reset-play.integration.test.ts` fails when a table is added that the script
neither resets nor keeps.

## The ending sweep

`ending-sweep` (`node dist/sweeps/ending-sweep.js`, cron `*/5 * * * *`) writes
the ending pages nothing else got to. Normally the turn route writes one right
after the last beat's response, and any read of the ended session tries again
while it's missing; the sweep is for a write a deploy cut short (an `after()`
killed mid-flight leaves no trace) and for a reader who never reopens the story.

It takes at most 20 ended sessions a run, oldest first, that ended over five
minutes ago, have no ending, are under 5 attempts and have had none in the last
two minutes, and writes them four at a time. Every write claims its attempt on
the row first (`storyline_sessions.ending_attempts` and `ending_attempted_at`),
so the sweep and the web pods never pay for the same ending twice, and a session
that has failed 5 times is left alone (the app is told `endingStatus:
'unavailable'`). It logs one `ending-sweep` line of counts per run (`owed`,
`written`, `failed`, `skipped`), and each failure as `ending_write_failed` with
the session id, attempt, `trigger: "sweep"` and the error code.

It needs `OPENAI_API_KEY` and `BRAMBLE_AI_MODE`, which it gets from the
`bramble-prd` group like every service. It's in `porter.yaml`, so the deploy
workflow's `porter apply -f porter.yaml` creates it; after the first deploy
with it, check that `ending-sweep` is listed as a job with its schedule in
Porter. To run it by hand:

```bash
porter app run bramble -- node dist/sweeps/ending-sweep.js
```

## Recasting next stories

The worker runs two recast lanes beside the import and pool lanes
(`src/worker/recast-lane.ts`): when a story ends, its next story is recast with
the player's own people (`src/lib/services/life/recast.service.ts`) for the
players `RECAST` and `LIFE_STATE` both cover. Each `story_recasts` row is the
job: a lane polls every 2 s, claims the oldest due row (`for update skip
locked`), and takes back one whose worker died once its 6-minute lease lapses
(a run is stopped at 330 s and recorded as a `timeout`),
so there is no separate sweep. Failures back off 15 s, 1 min, then 5 min, up to
5 attempts. Players wait on "finding your next story…" for at most 90 s, then
get the plain story.

Logs: `recast_finished` per run (lane, recast id, attempt, outcome, duration),
`recast_ready`, `recast_repairing`, `recast_failed` (`reason`: `provider`,
`invalid`, `moderation`, `timeout`), `recast_skipped` (`off`, `breaker`,
`no_cast`, `no_fit`), `recast_expired` (a player went on with the plain story)
(`attempts: 0` means no worker ever claimed it: check the worker) and
`recast_breaker_opened` (more than half of at least 10 attempts failed at the
provider in 15 minutes: recasting stops for 10 minutes). In a story for two,
`crossing_kept_back` counts beats that stayed on their side: `reason: recast`
for one naming someone the player was recast with, `reason: quoted` for one
repeating a reply the player typed. Watch the share of `recast_expired`
and `recast_failed` against `recast_ready`. `RECAST=off` turns it off without a
deploy (after the env sync).

## Backfilling "your life"

Players whose stories ended before "your life" existed get a starting mood and
social standing, and a timeline line for each finished story, from one model
call each (`src/scripts/backfill-life.ts`, `src/lib/services/life/your-life.backfill.ts`),
for the players `LIFE_SCREEN` and `LIFE_STATE` both cover. It reads only their
finished stories' ending pages (the 20 newest), never sets stats a decision has
already set, writes each player's lines and stats in one transaction, and skips
anyone with nothing owed, so it's safe to run again. Counts only in its output.
Run it locally first; running it against production is the user's decision:

```bash
pnpm exec tsx src/scripts/backfill-life.ts --dry-run
pnpm exec tsx src/scripts/backfill-life.ts --limit 20
# production, only when the user decides to:
porter app run bramble -- node dist/scripts/backfill-life.js --dry-run
```

A failure is logged as `your_life_failed` with `stage: backfill` and the
error's code; nothing is written for that player and a later run tries again.

## Backfilling the reader's canon

Players whose stories ended before the reader's canon existed (who they're
with, where and with whom they live, their school or work) get it from one
model call each (`src/scripts/backfill-player-canon.ts`,
`src/lib/services/life/canon.backfill.ts`), for every live player. It reads only their finished stories' ending pages (the 12 newest) and
who they met in each, writes only facts still unknown (never over what a
decision has set), and marks the player done (`player_canon.backfilled_at`) in
the same transaction, so it's safe to run again; two runs at once never
backfill the same player (a lease per player). Counts only in its output.
Run it locally first; running it against production is the user's decision:

```bash
pnpm exec tsx src/scripts/backfill-player-canon.ts --dry-run
pnpm exec tsx src/scripts/backfill-player-canon.ts --limit 20
# production, only when the user decides to:
porter app run bramble -- node dist/scripts/backfill-player-canon.js --dry-run
```

A failure is logged as `player_canon_failed` with `stage: backfill` and the
error's code; nothing is written for that player and a later run tries again.

## The storyteller

For the players `STORYTELLER` and `LIFE_STATE` cover, the next story is picked
when a story ends by the storyteller (`src/lib/life/storyteller.ts`): a repair
arc for someone hurt, lighter after heavy, a twist after light. It reads each
story's weight (`story_templates.weight`), judged once by `story.card` when a
story becomes ready (one small call, after the story is ready and announced;
logged `story_card_judged` with the weight, or `story_card_failed`). Seeds carry
theirs by hand (`SEED_CARDS`, written by the seed step). Stories ready before it
are judged once by hand:

```bash
porter app run bramble -- node dist/scripts/judge-story-cards.js --dry-run
porter app run bramble -- node dist/scripts/judge-story-cards.js --limit 50
```

`--dry-run` counts and calls no model; a judged story is never judged again. A
story without a card is still offered; it just counts as neither heavy nor
light. Each pick is logged as `storyteller_picked` (session and template ids,
`reason`: `chatgpt`, `duet`, `repair:<person id>`, `relief`, `twist`, `fit`,
`deck`, and how many people were kept out of a recast). `STORYTELLER=off` turns
it off without a deploy (after the env sync).

## The audience audit

Every ready story is judged once for Bramble's audience by `story.audience`
(`src/lib/services/pool/audience.service.ts`). A pool story whose premise hands
the player adult-only life (their own wedding, a pregnancy, a mortgage, a
household's lease, a business, divorce) is retired (`rejected`, `adult_life`;
its content is kept, as a `reported` story's is). A player's own ChatGPT story
is never retired for it (the user's call, 2026-12-09). Who "you" is written as
is recorded for every story (`you_pronouns`), so a pool story written for a
girl or a boy is offered only to players it fits.

- New stories are judged in the pool job beside the check: at flex for a story
  from an answer, at the normal tier for at most 15 s for a ChatGPT story (the
  player is waiting); past that, or on any failure, the story goes ready
  unjudged.
- Seeds carry their verdict by hand (`SEED_AUDIENCE`).
- A story for two's sides are never judged: their premise is the server's own,
  and retiring one side would strand the other player.
- Reddit stories are written outside the pool job, so only the backfill judges
  them.
- The arc sweep judges up to ten owed stories each hour (failed judgments,
  Reddit stories), so nothing stays unjudged.

Stories ready before it are judged once by hand, after a dry run, which calls
the model and writes nothing (with `--limit`, on a random sample):

```bash
porter app run bramble -- node dist/scripts/judge-pool-audience.js --dry-run --limit 50
porter app run bramble -- node dist/scripts/judge-pool-audience.js
```

`--limit N` and `--limit=N` both work; anything else stops it before it starts.
It prints counts only: `owed`, `queued`, `fits`, `adult_life` and
`adult_life_<origin>`, `adult_life_kept` (ChatGPT stories), `unreadable`,
`failed`, `skipped`, `you_she`, `you_he`, `you_they`, `you_anyone`. It waits and
tries again on the provider's 429s (30 s, 60 s, 120 s). A judged story is never
judged again, and a failed one is tried on the next run.

## The cast sweep

`cast-sweep` (`node dist/sweeps/cast-sweep.js`, cron `*/5 * * * *`) judges the
cast of each story that has ended into main, supporting and extra (life state,
`src/lib/services/life/cast.service.ts`), for the players `LIFE_STATE` covers.
It's its own job, not part of `ending-sweep`, so a slow run of model calls never
pushes the endings past their 600 s timeout.

It takes at most 20 sessions a run, oldest first, that ended in the last 7 days,
have their ending written and are owed a judgment (never judged, or judged by
the backfill before they ended), under 3 attempts and with none in the last
three minutes, and judges them four at a time. Each claims its attempt on the
row first (`storyline_sessions.cast_attempts` and `cast_attempted_at`). It logs
one `cast-sweep` line of counts per run (`castsOwed`, `castsJudged`,
`castsFailed`, `castsSkipped`), each judgment as `cast_judged` (session id and
counts) and each failure as `cast_judge_failed` (session id, attempt, error
code). A failure never touches the story or its ending.

Each covered player's current story is judged once by hand when life state is
turned on for them; its attempts aren't counted, and the story is judged again
by the sweep once it ends:

```bash
porter app run bramble -- node dist/scripts/judge-current-casts.js --dry-run
porter app run bramble -- node dist/scripts/judge-current-casts.js --limit 50
porter app run bramble -- node dist/sweeps/cast-sweep.js
```

After the first deploy with it, check that `cast-sweep` is listed as a job with
its schedule in Porter.

## The standings backfill

When `LIFE_STATE` is switched on for players (from `admins` to `on`), run the
standings backfill once, so the people in players' ChatGPT stories (their real
people) start from what has already happened in them rather than a blank
baseline (life state, `src/lib/services/life/standings.backfill.ts`). Only
ChatGPT stories are read. `--before` is when the switch took effect: only
choices settled before it are read, so nothing the consequence step records
live is counted twice. One model call per story; a player's stories run oldest
first, one after another, three players at a time; counts only in the output.
Each story is read once, so running it again is safe:

```bash
porter app run bramble -- node dist/scripts/backfill-standings.js --before <ISO time of the switch> --dry-run
porter app run bramble -- node dist/scripts/backfill-standings.js --before <ISO time of the switch> --limit 50
```

`--limit` counts stories. Each failure is logged as `standings_backfill_failed`
(session id and error code); nothing is written, and that story and the
player's later ones are owed again at once.

A story whose call fails every time holds that player's later ChatGPT stories
back, since they build on it. To let them through, mark it read by hand
(`storyline_sessions.standings_backfilled_at = now()` for that session id),
which records nothing for it.

## The reply sweep

`reply-sweep` (`node dist/sweeps/reply-sweep.js`, cron `*/5 * * * *`) writes the
replies that have come due in stories that paused for one (the story texts you,
`pauses.ts`), and sends a `reply_arrived` notification for each. It takes at
most 30 sessions a run whose `storyline_sessions.reply_due_at` has passed,
oldest first, one at a time, at any hour (since 2026-12-08). A reply waits for
the next run while they're out of battery. Its notification goes when the
reader usually plays (push.policy.ts, `nextGoodMoment`): at once inside their
play window, otherwise held on the beat (`story_turns.push_held_until`) and
sent by a later run, first thing each run (`sendHeldPushes`), unless they've
been back since; one that doesn't arrive is tried once more on the next run. A session that
already has an open turn (the reader asked for the reply themselves) only has
its due time cleared. It logs one `reply-sweep` line of counts per run (`due`,
`written`, `notified`, `held`, `noBattery`, `failed`, `waiting`, `setAside`, and
for held notifications `heldSent`, `heldSkipped`, `heldWaiting`, `heldFailed`;
`quiet` until 2026-12-08), and each failure as
`reply_failed` with the session id and the error's code; a failed reply stays
due and is tried again next run.

It needs `OPENAI_API_KEY`, `BRAMBLE_AI_MODE`, the APNs keys and `PUSH_ENABLED`
from the `bramble-prd` group, and `PAUSES_ROLLOUT` decides who gets pauses in
the first place (set it on the web service; the sweep only writes what's
owed). With `PAUSE_STORY_GOES_ON` on (the default), a beat written during the
wait still open is set aside for the reply once the reader has been away from
it 10 minutes (`setAside`); before that the sweep counts the session as
`waiting` and leaves the reply to follow the reader's next answer, with no
notification. After the first deploy with it, check that `reply-sweep` is listed as a
job with its schedule in Porter. To run it by hand:

```bash
porter app run bramble -- node dist/sweeps/reply-sweep.js
```

## The duet premise sweep

`duet-premise-sweep` (`node dist/sweeps/duet-premise-sweep.js`, cron
`20 * * * *`) keeps premises for stories for two ready: ten in all, the
hand-written seeds (`src/lib/duets/seeds`) counting. Each run writes at most
three, and none once the stock is full. Each one is written (`duet.write`),
held to the rules the schema can't hold (`premiseProblem`: never a couple), checked
(`duet.check`, a 4 or 5 to pass) and moderated, all on the `pool` stage (flex
first). Only a pass is kept, in `duet_premises`; a rejection writes nothing. It
logs one `duet-premise-sweep` line of counts per run (`stock`, `written`,
`rejected`, `failed`). It needs `OPENAI_API_KEY` and `BRAMBLE_AI_MODE`. To retire
a premise, set its `status` to `retired`: the duets that used it keep it, and no
new pair gets it. To run it by hand:

```bash
porter app run bramble -- node dist/sweeps/duet-premise-sweep.js
```

## Health checks

| Endpoint      | Answers                           | Checks                                                    |
| ------------- | --------------------------------- | --------------------------------------------------------- |
| `/api/health` | should this process be restarted? | nothing outside the process                               |
| `/api/ready`  | should traffic come here?         | Postgres `SELECT 1` + Redis `PING`, 2s budget, 200 or 503 |

They are deliberately different. A dependency check wired to liveness restarts
every replica the moment Postgres blips, turning a brief outage into a cold start
under load. Readiness takes one replica out of rotation instead. `/api/ready`
names the failed dependency (`{"status":"unavailable","failed":["redis"]}`) and
never the error behind it, because both clients put connection strings — and
therefore credentials — into their messages.

## Graceful shutdown

`terminationGracePeriodSeconds: 960` on the worker is **load-bearing, not
padding**. On SIGTERM the worker stops claiming and lets in-flight extractions
finish. If the platform kills it first, that promise is decoration: a paid-for
model call is wasted and the row waits out its fifteen-minute reclaim window
before another worker picks it up. Keep it above `IMPORT_TIMEOUT_MS` in
`src/worker/import-worker.ts`.

The web service gets 180s for the same reason at a smaller scale — a turn is a
model call, and killing one mid-flight bills for nothing.

## Applying the manifest

`porter.yaml` is not read automatically — something has to apply it, and that is
`-f porter.yaml` in `.github/workflows/porter-app-6001-bramble.yml`. Without the
flag a deploy ships code and leaves services as they were, so a job added to the
manifest silently never runs. After adding one, check it in Porter. The project
id is **not** a field in the manifest (it has no such key); it is passed to the
CLI, which is why it is recorded here instead.

```bash
PORTER_TOKEN="$PORTER_DEPLOY_TOKEN" \
PORTER_PROJECT=19721 \
PORTER_CLUSTER=6001 \
porter apply -f porter.yaml
```

| Variable         | Value        | Source                                                                                            |
| ---------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| `PORTER_PROJECT` | `19721`      | the Porter project                                                                                |
| `PORTER_CLUSTER` | `6001`       | the EKS cluster's id in Porter                                                                    |
| `PORTER_TOKEN`   | _(a secret)_ | a Porter API token. A GitHub Actions secret — **never a committed value, and never in this file** |
| `PORTER_TAG`     | optional     | an image tag to deploy instead of building                                                        |

Linking the repository in Porter's dashboard generates a
`.github/workflows/porter_stack_bramble.yml` that does this on every push to the
deploy branch, and fills all three values itself. That is the intended path —
this block is for applying a manifest change by hand, and for knowing what the
generated workflow is doing.

Porter's REST API is served from **`dashboard.porter.run`**, not `api.porter.run`
— the latter answers `521` to every path, which looks like an auth failure and is
not one. Worth knowing before debugging a token that is fine:

```bash
curl -H "Authorization: Bearer $PORTER_TOKEN" \
  https://dashboard.porter.run/api/projects/19721/clusters
```

Note that CI's `Docker Image` job is **not** a deploy: it builds the image and
throws it away, with no registry credentials involved, so that a broken
Dockerfile fails the pull request. Porter does its own build from this same
Dockerfile.

## First deploy

The order matters in one place: **`predeploy` runs the migrations, so the
datastores and the environment group have to exist before the first deploy.**
Deploying earlier fails on a missing `DATABASE_URL` — correctly, but confusingly.

1. **Datastores.** Create Postgres and Redis in Porter (project `19721`, cluster
   `6001`) rather than in the AWS console. Porter provisions RDS and ElastiCache
   into the cluster's own VPC and attaches the security groups itself, so the app
   can reach them with no networking by hand — which is the whole reason to do it
   this way, and why no AWS credentials are needed anywhere in this process.

   Postgres must be reachable as `…?sslmode=require` (see _Postgres TLS_), and
   Redis as `rediss://`, which means enabling in-transit encryption when you
   create it — it cannot be turned on afterwards without replacing the cluster.

2. **Secrets.** Generate the two that are ours:

   ```bash
   openssl rand -base64 32   # IMPORT_MASTER_KEY
   openssl rand -base64 32   # CONTACT_HASH_SECRET  (any ≥32 chars)
   ```

   Put them, both connection strings, and everything else under _Runtime
   environment_ into Doppler `prd`, which starts empty.

3. **Environment group.** `bramble-prd` — the name must match `envGroups` in
   `porter.yaml`, and Porter requires it to exist _before_ a deploy references it.

   Run the sync rather than filling it in by hand. Doppler is the source of truth,
   and a dozen dashboard fields re-typed on every rotation is how a staging value
   reaches production:

   ```bash
   doppler run --config prd -- node scripts/sync-env-group.mjs --dry-run   # inspect
   doppler run --config prd -- node scripts/sync-env-group.mjs             # apply
   ```

   It exits non-zero and names what is still missing, so it doubles as the
   readiness check for everything above. It needs the Porter CLI
   (`brew install porter-dev/porter/porter`) and authenticates from
   `PORTER_API_KEY` in Doppler — no browser login.

   The script owns the plain/secret split, which is the part that must not be done
   by hand: Porter withholds secrets from the Docker build, and the `NEXT_PUBLIC_*`
   values have to reach it. See the `PUBLIC` set in the script.

   Environment groups have **no REST API** — `porter env create` is the only
   supported route besides the dashboard, and the cluster-scoped endpoint that
   looks like one answers 500. Groups are project-scoped and synced to AWS Secrets
   Manager, so they do not appear in the legacy cluster-scoped listing either.

4. **Link the repository.** In Porter, point the app at `Bramble-World/bramble`
   and the `main` branch. Porter commits a
   `.github/workflows/porter_stack_bramble.yml` that builds from this `Dockerfile`
   and applies this `porter.yaml` on every push, filling `PORTER_PROJECT`,
   `PORTER_CLUSTER` and `PORTER_TOKEN` itself. This is the intended path; the
   `porter apply` block above is for applying a manifest change by hand.

5. **Deploy.** The first run builds the image, runs `predeploy`
   (`node dist/db/migrate.js`) against the empty database, and starts the four
   processes. A failed migration exits non-zero and blocks the release rather than
   letting new code meet an old schema.

6. **Domains.** Point `api.brambleworld.com` and `www.brambleworld.com` at the
   web service — see [DNS](#dns) for why the apex is not one of them.

7. **Clerk webhook.** Only now, because it needs the domain to resolve: add
   `https://api.brambleworld.com/api/webhooks/clerk` to the Clerk **production**
   instance and copy the signing secret into `CLERK_WEBHOOK_SIGNING_SECRET`.
   Without it the route rejects every delivery — closed by default, and silent, so
   if user records stop appearing this is the first thing to check.

8. **Verify.**

   ```bash
   curl https://api.brambleworld.com/api/health   # {"status":"ok"}
   curl https://api.brambleworld.com/api/ready    # {"status":"ok"}
   ```

   A 503 from `/api/ready` names the dependency that is not wired up. A **500**
   means something else entirely, because an unconfigured dependency is a 503 by
   design — so a 500 here is a bug, not a configuration gap.

   Then watch the worker's logs for `worker_started`. It polls every two seconds
   and logs nothing until an import arrives, so silence is the healthy state.

## Rolling back

`autoRollback` is not enabled in `porter.yaml`, so a bad release stays up. Roll
back from Porter's dashboard, or redeploy a known-good image tag with
`PORTER_TAG`.

**Migrations do not roll back.** Drizzle generates forward-only SQL and there are
no down migrations, so a deploy that drops or rewrites a column cannot be undone
by reverting the code. Treat a destructive migration as a separate, deliberate
release: ship the additive half first, let it run, then remove what is unused.

## Verifying a change locally

```bash
# Builds with nothing configured — the property CI relies on.
docker build -t bramble:local .

# Web, against a local Postgres and Redis.
docker run --rm -p 3000:3000 --env-file .env.local bramble:local
curl localhost:3000/api/health && curl localhost:3000/api/ready

# The same image, started the other three ways.
docker run --rm --env-file .env.local bramble:local node dist/db/migrate.js
docker run --rm --env-file .env.local bramble:local node dist/worker/import-worker.js
docker run --rm --env-file .env.local bramble:local node dist/sweeps/import-sweep.js
```

Locally, without Doppler, `pnpm dev:all` runs the Next dev server and the worker
together; `pnpm worker` runs the worker alone, and `pnpm sweep:arc` /
`pnpm sweep:imports` run the sweeps on demand.

## Request logs

Every API request writes one JSON line on the `web` service (`src/lib/api/request-log.ts`):

```json
{
  "event": "request",
  "requestId": "3f9a1c2e",
  "method": "POST",
  "route": "/api/v1/sessions/:id/turn",
  "status": 429,
  "code": "RATE_LIMITED",
  "ms": 41,
  "client": "ios/1.2 (16)"
}
```

Ids in the path are replaced (`:id`, `:n`), and the query string is dropped. `code` is the error response's code, never its message. The response carries `X-Request-Id`, so a request seen on a phone can be found here. Bodies, headers other than the client's build, and who made the request are never logged. Health checks aren't logged.

Find them with `porter app logs bramble --project 19721 --cluster 6001 --service web --search '"route":"/api/v1/sessions/:id/turn"'`, or search a status such as `"status":5`.

A failed model call writes its own line, with the provider's fixed fields only:

```json
{
  "event": "generation_failed",
  "prompt": "turn.generate",
  "as": "GenerationFailedError",
  "name": "AI_RetryError",
  "status": 500,
  "type": "server_error",
  "callerGaveUp": false,
  "durationMs": 21877
}
```

`callerGaveUp` is true when the app had already disconnected. A beat or consequence that fails with a 5xx, or with no status (a dropped connection), is tried once more before the request fails; a 4xx is not.

## Merging duplicate people (one-off)

`merge-duplicate-people` merges each covered player's duplicate people (the same person minted once per story before recasting; rules in `src/lib/life/duplicates.ts`). It covers the players `MERGE_PEOPLE` and `LIFE_STATE` both cover, and prints counts and ids only. It is idempotent. Run it by hand, in this order, once the change is promoted to `main`:

1. **Dry run**, to see the counts and who would be merged or kept apart (writes nothing):
   `porter app run bramble -- node dist/scripts/merge-duplicate-people.js --dry-run`
2. **One admin account first**, then check it with `show-life`:
   `porter app run bramble -- node dist/scripts/merge-duplicate-people.js --user <admin user id>` (or `--email <admin email>`, which refuses any account that is not an admin)
   `porter app run bramble -- node dist/scripts/show-life.js <that admin's email>`
   Their people should each appear once, with standing, line, memory and tier carried over.
3. **The rest in batches, off-peak** (a write about a duplicate made during its merge fails and is logged, and a beat written at that instant can keep a stale sender id):
   `porter app run bramble -- node dist/scripts/merge-duplicate-people.js --limit 50`
   then carry on from the `lastUserId` the last run printed:
   `porter app run bramble -- node dist/scripts/merge-duplicate-people.js --limit 50 --after <lastUserId>`
   until a run reports `"players":0`.

Each merge logs `people_merged` (ids and counts), each pair kept apart `people_merge_skipped` (with a `reason`), and each failure `people_merge_failed` (with a code). A failed group is left exactly as it was and can be run again. A run exits 1 if any group failed.
