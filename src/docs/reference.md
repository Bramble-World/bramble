# Bramble Data Model — Reference

This document explains what every table and field in the Bramble schema represents and why it's shaped the way it is. It reflects the schema as of the full walkthrough in this conversation, including every architecture decision resolved along the way.

---

## Core identity

### `users`

One row per Bramble account — or per **guest**, someone playing on the iPhone before signing up. Root of ownership for everything else. Follows the existing project convention (`clerkId`, soft-delete via `deletedAt`, partial unique index on active email).

- `clerkId` / `email` — the Clerk identity. **Null only for a guest**; a CHECK (`chk_users_account_identity`) requires both on every other row.
- `isGuest` — true until the guest signs up. A guest is a real user, so the whole play loop works for them without a branch; signing up either sets `clerkId`/`email` on this row and clears the flag, or moves everything the guest owns to an existing account and deletes this row.
- `guestExpiresAt` — when an unsaved guest is deleted (seven days after creation), by the hourly guest sweep. Also the guest token's expiry. Null for an account.
- `appAttestKeyId` — the App Attest key a guest was created with, so one attested key holds at most one live guest (a partial unique index). Cleared on sign-up.
- `role` — `player` (the default) or `admin` (`user_role` enum). Copied from the Clerk user's public metadata `{ "role": "admin" }` by the Clerk webhook (`user.created`, `user.updated`) and on first provisioning; Clerk is the source of truth. An admin has unlimited energy and sends no analytics; nothing else differs. Returned only to the reader themself, as `GET /api/me`'s `isAdmin`.
- `timeZone` — the player's IANA time zone (`time_zone`, text), from the iPhone's `X-Bramble-Timezone` header on any request, kept when it is a valid zone and differs from what is stored (`rememberTimeZone`, `src/lib/services/users/time-zone.ts`); anything else is ignored, never refused. Never set for a guest. soon puts plans on real dates in it; null until an app has sent one (dates are then worked out in UTC and marked approximate).

### `pushDevices`

One install of the iPhone app that accepts push notifications: its APNs `token`
(unique across users, so a phone that changes hands moves), the `environment` that
issued it, and an IANA `timeZone`. Cascades from `users`. Holds no story content.

### `pushSends`

One notification the push sweep sent: its `kind`, the latest turn when it went out,
and an `ordinal`. Holds the limits and makes a repeated sweep harmless. No text.
The reply sweep's `reply_arrived` is kept here too, anchored to the reply it wrote.

### `rebornAnswers`

A reborn player's answer to one of the three questions about their "last life",
asked on the iPhone before sign-up: `question` (1–3), `role` (who changed their
life; question 2 only, from a fixed list) and `text`, the player's own words about
their real life. One row per `(userId, question)`, so a changed answer replaces
the last. Only answers the safety check passed are here: a flagged answer is never
written and removes the one it replaced. Meant to become storylines other players
live. Cascades from `users`, and moves to the account on a claim, the guest's
answers replacing the account's for the same questions.

### `storyTemplates`

The shared pool of stories, and the queue that fills it. Every storyline belongs
to one player, so the pool holds **templates** rather than storylines: a
template is copied into a player's own rows (persons, characters, events, a
session) when it's offered after their story ends (`src/lib/services/pool`).

- `origin` — `seed` (the team's, in `src/lib/pool/seeds`, upserted by `slug` after every migration), `reborn` (written from an answer), `reddit` (reserved).
- `userId` — the author; null for a seed. Cascades from `users`, so an author leaving takes their stories out of the pool.
- `sourceAnswerId` — the answer it was written from; cascades, so withdrawing or replacing the answer, or a guest expiring, removes it.
- `sourceContextId` — for a `chatgpt` story, what ChatGPT sent (`chatgpt_contexts`), deleted once the story is written or refused, so `set null` on every finished row. A `chatgpt` story is written for its `user_id`, keeps the names it was given, and is only ever offered to that player.
- `status` — `pending` → `generating` → `ready`, or `declined` (the writer said the answer can't carry a story), `rejected` (the check refused it: an identifier, a quote, minors, abuse, self-harm, moderation, or a quality score under 4), or `failed` (out of attempts). Declined and rejected are final and keep no `content`.
- `reason` — a code for anything not ready. Never text.
- `qualityScore` — the check's 1–5, kept on rejections too so the bar can be tuned.
- `content` — the story (`storyTemplateSchema`), only once `ready`.
- `attempts`, `nextAttemptAt`, `startedAt` — the queue, claimed by the worker's pool lanes like `imports`. A saved answer's story waits 10 minutes (`SETTLE_MS`) so edits during onboarding don't each pay for one.

A copy is linked back by `storylines.templateId`, `on delete set null`: a player
already playing a story whose author leaves keeps it.

`origin = duet` is one side of a story for two: written for its `user_id` from
a duet premise (a seed in `src/lib/duets/seeds` or a written one in `duet_premises`), with the other player cast by first name, and
`duetId` set. Like `chatgpt`, only ever that player's, and offered first.

### `invites` and `duets`

- **`invites`**: a 6-letter `code` (unique), the `inviterUserId` (cascades), the `inviterName` they typed, `expiresAt` (7 days), and once accepted `acceptedByUserId` (`set null`), `acceptedAt` and the `duetId` it made (`src/lib/services/invites`).
- **`duet_premises`**: premises the model wrote (`duet.write`, checked by `duet.check`) beside the hand-written seeds: a `slug` (`gen-` and 8 hex digits, what `duets.premise` holds), `status` (`ready`, or `retired`: kept for the duets that used it, given to no new pair), the premise `content` and its `qualityScore`. About nobody, so it has no user column. Kept topped up to ten by `duet-premise-sweep` (`src/lib/services/duets/duet-premise.job.ts`).
- **`duets`**: the `premise` slug and, per side (A the inviter, B the invitee), the player, the name they gave, their `duet` template, their storyline once started (`storylines.duetId` points back), and the character on that side who is the other player (found by `side*PartnerIndex` in the premise's cast when the side is copied). Every reference is `set null`. Before an account is deleted, `forgetDuetPartner` renames that player's character on the other side, everywhere in that storyline or the unstarted template, to a neutral first name, and the row keeps only that name for them (`src/lib/services/duets`).

- **`duet_crossings`**: what one side did that the other side's character would know, waiting to open the other side's next beat (`src/lib/services/duets/crossings.service.ts`): the `duetId`, the receiving `toUserId` (cascades), `fromSide`, the receiving `toStorylineId` (null while that side hasn't started), the beat's `title` and `description` as the side it came from recorded them, and `status` (`queued`, `delivered` with `deliveredTurnId`, or `dropped`). Queued by the duet version of the consequence step (`consequence.duet`, which adds `partnerKnows` per beat), delivered by the receiving side's turn prompt (`crossing`), at most three waiting per side. When a player leaves, every row from their side is deleted.

### `persons`

A real contact from the user's life — a sister, a coworker, an ex — stored **once per user**, regardless of how many storylines they appear in. This is the anchor that makes cross-storyline continuity possible: the same real person is the same `persons` row everywhere.

- `sourceContactRef` — a **hashed** phone number or email, used only to detect "have I already created a person for this contact" on re-sync. Never a raw phone/email. Unique per `(userId, sourceContactRef)`.
- `isSelf` — true for exactly one `persons` row per user: the account holder themselves. This lets the user be cast as a `character`, have a `voiceProfile`, and participate in relationships like anyone else. Enforced by a partial unique index (`WHERE isSelf = true`).
- `voiceProfile` — canonical vocabulary, tone, quirks, and sample turns, extracted from how this person actually communicates. Aggregated across every storyline they've appeared in.
- `pronouns` — `he` / `she` / `they`, when the reader said which (the iPhone's naming screen does; a skipped choice is stored as `they`). Null for people an import created. Rendered into the turn and consequence prompts' cast lists.

### `personRelationships`

The **structural, persistent** fact of what two real people are to each other — siblings, coworkers, close friends. Set once per pair, true regardless of which storyline you're looking at. Deliberately separate from the _narrative_ dynamic (see `characterRelationships` below), the same way `voiceProfile` lives on `persons` while storyline-specific voice deviation lives on `characters`.

- `personAId` / `personBId` — the pair. A `CHECK` constraint (`personAId < personBId`) plus a unique index guarantees the database itself rejects a reversed-duplicate insert — the app must sort the two UUIDs before writing.
- `relationshipType` — "siblings," "coworkers," etc. For a person named in iPhone onboarding, the chip the reader picked: `ex`, `old_friend`, `crush`, `boss` or `sibling`. The story's setup is written per relationship (`src/lib/onboarding/premises.ts`: a crush is never written as a past partner), and the turn, consequence, arc and ending prompts render the reader's own relationships with what they mean, not just the label (`src/lib/ai/prompts/relationship.ts`: "Mae is your crush: you have never been together…"); any other type is rendered as its label.

---

## Storylines and their structure

### `storylines`

One row per generated story.

- `sourceSurface` — which app the underlying messages came from (`'imessage'`, `'email'`, ...). Plain `text`, not an enum, so adding a new surface never requires a migration.
- `setting` — optional narrative flavor, distinct from `sourceSurface`. Where the data came from vs. what world the story is framed as taking place in.
- `tone` — LLM-generated and LLM-consumed descriptor (e.g., "wistful and a little chaotic"). Stays `text`, not an enum, since there's no user-facing picker — this is never chosen from a fixed list.
- `status` — lifecycle state: `pending` → `generating` → `ready` / `failed`. Answers "is this storyline currently viewable," not "is a background job running" (that's a separate, deferred concern — see Architecture Decisions).
- `failureReason` — set when `status` is `failed`; holds enough detail to debug or explain the failure.
- `arcSummary` — a computed, high-level description of how things changed over the storyline (e.g., "started distant, ended reconciled"). Derived from `events` after the fact, not authored directly.
- `templateId` — the pool story this was copied from, or null. `set null` when the template goes. Also how the pool knows what a player has already played.
- `targetBeats` — the story's soft length, 20 by default. Not an outline: the turn prompt is told it may end the story from `targetBeats - 4` and must by `targetBeats + 4` (`endingBounds` and `storyPhase` in `src/lib/services/generation/story-phase.ts`). Storylines already played when endings shipped were raised to their longest playthrough + 8 (migration `existing_stories_room_to_end`). Turns requested by the Mac app never end (`clientShowsEndings`).
- `openingId` — the scripted opening the story was written from (`are_you_up`): set only on the first story, the one a guest starts from the 1:47 am phone (`createGuestStory`), null on every other. **The first story ends exactly on its `targetBeats`** (beat 1 is the scripted one): 5 (`FIRST_STORY_BEATS`), since 2026-11-27; 10 before 2026-11-25, and 5 or 10 at random in the length test between. An ending is refused before that beat and required on it, and the five beats before it are told how many are left (`beatsToEnding`), so they build to it and the beat before is the decision the ending turns on. At 5, the guest plays 3 beats, signs up, gets the call (beat 4), and the next beat is the ending. First stories written before this were marked by the migration `first_story_and_ending_retries` (every first story's setup ends on the scripted beat "Two texts at 1:47 AM", which no other story has); one already past beat 10 then ends on its next beat.
- `arcSummaryGeneratedAt` — timestamp of the last recompute. Recomputation is **session-based**: triggered when a `storylineSession` goes idle, if any `conversation_generated` events were added since the last recompute. Compare against the latest event's `createdAt` to detect staleness.

### Life state: `personStandings`, `personStandingChanges`, `personFacts`

How each person in a player's life sees them, kept **across stories** (unit 1 of the life build, `src/lib/services/life/life.service.ts`; pure arithmetic in `src/lib/life/standing.ts`). About one person's view of the player, so the player is implied by `userId` and never stored as a second person; the player's own `isSelf` person never has a standing. Every row cascades from `users` and `persons`.

- **`personStandings`** — one row per person: `closeness`, `trust`, `tension` (hidden 0–100 scales, CHECKed), `line` (where they stand, in a few plain words) and `memory` (the one thing they'd bring up). Created at the person's baseline (`baselineFor`, from what they are to the player) the first time a decision moves them.
- **`personStandingChanges`** — every change, with the `turnId` and `storylineId` that caused it (`set null` when those go), the deltas that really moved (after clamping at the scale's ends) and the standing after. So a later reader can show what moved, and know a standing as of any beat without leaking past the playhead.
- **`personFacts`** — what a person knows about the player, newest `MAX_FACTS_PER_PERSON` (30) kept.
- `source` is `consequence` (the consequence step) or `backfill`.

Written by the consequence step for players `LIFE_STATE` covers (`admins` by default, `on`, `off`): it uses `consequence.life` (or `consequence.duet.life`), which adds "How they see the reader" (each person in words, never the numbers) after the timeline, where it can't break the prompt cache, and returns `standing` changes, clamped to `MAX_STEP` (10) per scale. They land after the story's own consequences commit, in their own transaction; a failure is logged as `life_state_failed` and dropped (invariants.md §5). New facts must be new: the prompt says never to restate what a person already knows, and `newFacts` drops exact repeats.

**Backfilled** from players' ChatGPT stories only (unit 1, PR 2: players start building life state from the stories about their real people, not a blank baseline), by `src/scripts/backfill-standings.ts` (`--before <ISO>` required, `--dry-run` counts only, `--limit N`), run by hand when `LIFE_STATE` is switched on for them (`src/lib/services/life/standings.backfill.ts`). `--before` is when it was switched on; a player's cutoff is that, or, if earlier, when the decision behind their first `consequence` change was settled (admins, covered first) (`backfillCutoffs`). It reads every session of a story made from the player's ChatGPT stories (the storyline's template has `origin: chatgpt` and is the player's) whose first choice was settled before the cutoff, not backfilled yet, for covered players; never a pool story, the first story, a story for two or an import, and never a guest's or a deleted account's. A player's stories go oldest first, one model call each, one after another: the people in ChatGPT stories are the player's real people, matched across stories, so a later story is shown where the earlier left them (line, memory, facts) and builds on it; a failure stops that player's run there, and a later story waits for the earlier (`backfillStandings` takes only the player's oldest owed story). Each reads the playthrough only up to the first choice whose consequences weren't settled (or abandoned) before the cutoff: that choice and everything after are the consequence step's, settled with life state or about to be, so nothing is counted twice. The model (`standings.backfill`, the consequence stage's model) is shown that playthrough and the cast the reader had met by its last choice (the furthest beat those choices' consequences wrote, or where the story began; not where the reader is now), and returns, for each person it may record, how far this story moved them, a line, a memory and facts. It may record only people the live step has never touched: no standing, one still at its baseline (no change, fact, line or memory), or one only the backfill has written (every change and fact `backfill`); anyone else is left out of the prompt and checked again under the row's lock, so a standing the live step wrote is never touched. Clamped like the consequence step (`applyDelta`, `cleanText`, words only when they change, `newFacts` against what they already know: at most 2 new facts, the newest 30 kept) with a step limit per story, `MAX_STEP` per choice read but never more than `MAX_BACKFILL_STEP` (30) per scale (`backfillStepLimit`), and filtered like the writer's view (`withoutUnmet`). Only the player's own non-self `persons` are written. Changes and facts are recorded with `source: 'backfill'` and no `turnId`; someone left unmoved gets no row. Once per session: `storylineSessions.standingsBackfilledAt` is set at the end of the same transaction as the writes, guarded, so a failure or a lost race leaves nothing written; `standingsBackfillAttemptedAt` is a lease (`STANDINGS_BACKFILL_LEASE_MS`, 5 minutes) so two runs never pay twice, let go after a failure. It never writes the story, its turns or its playhead. A failure is logged as `standings_backfill_failed` (session id and the error's code only); the run prints counts (`backfill_standings`).

Read by the beat writer for the same players, in the turn prompt (`turn.generate`, or the writer `turnPromptFor` composes, below: its name, schema and system prompt never change with life state, so neither does anything cached; its logged `shape` shows a "How they see the reader" section when it's there). `generateTurn` reads the standings recorded in the story (`recordedStandingsIn`) alongside the story's context, with coverage decided from the role `assertMayPlay` already read, then shows "How they see the reader" for every non-self character on the page whom the player has already affected, meaning a `personStandings` row exists (`standingsForBeat`). People still at their baseline are left out, to keep the prompt short: the cast and relationships already say what they are to the player. The consequence step sees the whole timeline, so any line, memory or fact that names someone in the story the reader hasn't met (first name, whole word, any case) is dropped before the writer sees it, and the rest of that person's standing kept (`withoutUnmet`); the consequence prompt is also told to write only what has happened up to and including the decision, about people already met. The section, with its rules just before it in the user section (let it shape how they act, show it rather than announce it, never quote it, what happens on the page wins, and in a story for two what the other player did wins), sits after the playthrough, so every cache break is the usual prompt's. Nobody recorded, life state off, or a failure reading it (logged as `life_state_failed` with `stage: turn`, the session id and the error's code, or its cause's for a wrapped Postgres error) all give exactly the usual prompt: reading life state never costs a beat. Stories copied from templates mint new `persons` per story unless they are recast with the player's own people, or a role is someone the player already has by name (both below), so a standing follows a person as far as those reuse them.

Shown to the player (unit 3, "standing on screen"; `src/lib/services/life/on-screen.service.ts`, pure rules in `src/lib/life/on-screen.ts`) for players `STANDING_ON_SCREEN` (`admins` by default, `on`, `off`) and `LIFE_STATE` both cover. Read-only; nothing new is stored.

- **`standing`** on the current story's cast (`GET /api/v1/storylines/{id}`) and on a person (`GET /api/v1/people/{id}`): `{ cells, line, remembers, moved }`, only for people met in the player's current story (`currentPlaythrough`, met by its playhead as the cast is). `cells` is closeness on a 10-cell bar (`cellsFor`); with no `personStandings` row it's the baseline `baselineFor` gives the relationship in this story (the story's pair between the player's character and theirs, typed from `personRelationships`, as the consequence step reads it, so the bar doesn't jump at the first change), with `line` and `remembers` null. `moved` is the sign of `closenessDelta` in the person's latest `personStandingChanges` row in this storyline (`closer`, `further`, null for none or 0). On the cast, only when the playthrough the cast is cut by is the current one. A line or memory naming someone in the story not yet met is null (`withoutUnmet`). Trust, tension, the 0–100 numbers and facts are never read.
- **`remembered`** on the turn being shown (`POST .../turn`, `GET /sessions/{id}`): at most one person who'll remember an earlier decision, from `personStandingChanges` (`source: consequence`) in this session whose `createdAt` falls between the previous turn's creation and this one's. Consequences settle after the beat they led to, so a decision is normally told two beats on; the window gives each change to one beat, so nothing is told twice, but two decisions settling in one window (a late settle) are told as one, and met is read at read time, so a re-read can differ once more people are met. Each entry's `moved` is that change's direction (`movedBy`). Worth telling: a new `memory`, or `|closenessDelta|` ≥ `REMEMBER_CLOSENESS` (5); of several, a memory first, then the biggest move, then the newest (`pickRemembered`). Only people met by the session's playhead; a memory naming someone unmet counts as none, before picking.
- **Sooner on a stream:** after a streamed beat's `done`, the turn route (`lateRemembered`) keeps the stream open up to `lateRememberedTiming.waitMs` (15 s), polling every 250 ms: once no earlier choice of the session is still settling (a lease within `CONSEQUENCE_LEASE_MS`), and allowing life state 1.5 s to land, it picks from changes recorded after the beat was written (the same rules) and sends `event: remembered`. Not when the beat already carries a note or is an ending, or when no settle was under way. `storyTurns.rememberedToldAt` marks the choice told (a guarded update, before the send), and every beat's window leaves told choices out, so a choice is told at most once. Reads only: no lock or lease is held, so the next `/answer` and `/turn` never wait for an open stream. With `SETTLE_ALONGSIDE` the settle is under way by `done`; without it, it starts after the response and the stream closes at once.
- Every read is scoped to the player's `userId`, so in a story for two neither side reads the other's. A failure is logged as `standing_on_screen_failed` (`stage`, error code) and the field is left off: it never costs a response.

#### Cast tiers: `persons.castTier`

Who a player's life is about, in a TV show's tiers (unit 2 of the life build, step 1; `src/lib/services/life/cast.service.ts`, rules in `src/lib/life/cast.ts`): `main` (the people they come back for, at most `MAIN_CAST_MAX`, 5), `supporting` (recurring, secondary) and `extra` (there for a scene). Null until a story the person is in has been judged; never set on the `isSelf` person.

- **Judged** by `cast.tiers`, shown one playthrough up to its playhead: its cast (what each is to the reader, and their standing's `line` and `memory` when there is one) and its beats. Unknown ids and the reader are dropped.
- **Combined** in code, for everyone in the story, judged or left out by the model: a person's tier is the highest of what they held, the judgment and their record (`floorTier`: at least `supporting` with a `memory` or `SUPPORTING_MOVEMENT` (10) of standing movement; `main` for the other player's character in a story for two). A later story never demotes anyone. The one way down is the cap: past 5 main, the least involved (least recently cast, then not a duet partner, then least movement) step down to `supporting`. One transaction, every person of the player locked in id order (`FOR NO KEY UPDATE`, so rows that reference them aren't blocked).
- **When:** the `cast-sweep` job (`src/sweeps/cast-sweep.ts`, every five minutes, its own job so it never holds up `ending-sweep`): ended sessions with an ending, within `CAST_SWEEP_WINDOW_MS` (7 days), owed a judgment (`castOwed`: never judged, or judged before they ended), for players `LIFE_STATE` covers (filtered in SQL). Each player's current story, ended or not, is judged once by `src/scripts/judge-current-casts.ts` (`--dry-run`, `--limit N`); a story it judged mid-way is judged again by the sweep once it ends.
- **Attempts:** `storylineSessions.castAttempts`/`castAttemptedAt` are a lease like the ending's (`CAST_LEASE_MS`, `CAST_MAX_ATTEMPTS` 3), and `castJudgedAt` is when it was last judged. The backfill's attempts take the lease but aren't counted, so a failed backfill never uses up the attempts the end-of-story judgment has. A failure is logged as `cast_judge_failed` (ids and code only) and never touches the story or its ending (invariants.md §5).

Read by recasting (below) and shown to the player, never by name, as "your people" and "around you" (`GET /api/v1/people`, below); nothing reads a tier into a beat's prompt. `show-life` prints them.

#### Recasting the next story: `storyRecasts`

The player's people come back (unit 2 of the life build, step 3; `src/lib/services/life/recast.service.ts`, rules in `src/lib/life/recast.ts`). When a story ends and its next one is chosen, the player's main cast (and, for roles nobody in it fits, their supporting cast) takes the roles that fit, and the story is rewritten around their history: how they feel, what they remember, what they know. Covered by `RECAST` (`admins` by default, `on`, `off`) and only where `LIFE_STATE` covers the player too.

- **Asked for** when the next story is chosen: right after the last beat (`scheduleNextStory`, after the turn route's response) or on the first read of the ended session. One `storyRecasts` row per session and template; it is the job. Two reads choosing at once keep the first pick (a conditional update), so one recast is asked for.
- **Written** by the worker's recast lanes (`src/worker/recast-lane.ts`, 2 lanes, polling every 2 s). On the first attempt only, the ended story's cast is judged first (`judgeCast`), waited for at most 20 s before going on with the tiers held. `story.recast` casts and rewrites; code checks it (`problemsWith`: same roles in the same order; each recast role under the person's exact name and pronouns; each person once; nobody recast sharing a first name with a role that stays; the recast person named wherever the original was; no replaced name, nor any word of a full one, left anywhere; nobody of the player's people without a role named anywhere; nobody fixed recast; capitalised names matched case-sensitively, so "Will" the name never trips on "will") and the template schema's limits. A version with problems is asked for once more, shown that version and the problems (zod's issue paths included). Then moderation. A story nobody fits is `skipped` (`no_fit`) and played as written.
- **Stories for two:** only roles unique to this player's side may be recast. The other player's character and every role the other side has too (by name) are fixed (`fixedRoles`); with nothing left, the story isn't recast. And a beat naming someone this side was recast with (a person of the player's from before the story) never crosses to the other side (`queueCrossings`, logged as `crossing_kept_back`, counts only).
- **Retries:** a transient provider error is tried again at once; any failure counts the attempt and backs off 15 s, 1 min, then 5 min, up to `RECAST_MAX_ATTEMPTS` (5). The row's lease (`RECAST_LEASE_MS`, 6 min, past the 330 s a run may take) is taken back from a worker that died, and a worker whose claim was taken over writes nothing (its result must match the row's attempt). The lane's poll is its own backstop, so there is no sweep. A breaker (Redis, `recast:*`) skips recasting for 10 minutes once more than half of at least 10 attempts in 15 minutes failed at the provider (timeouts and provider errors only, once per attempt; a version the checks or moderation turned down doesn't count).
- **Offered** (`nextStoryAndStatus`, one decision for `next` and `nextStatus`): a ready recast of the story for this player, from any ending, is the card. While one is pending or running and asked for under `RECAST_WAIT_MS` (90 s) ago, `next` is null and `nextStatus` is `preparing`. Past the wait it's `expired` (if it became ready at that moment instead, it's shown: no card showed the plain story yet), and on that first plain card only, another story already recast for the player and unplayed takes its place; otherwise the plain story. An expired recast is never used. Starting never waits, and copies exactly the version the card showed.
- **Copied** with the same people: `copyTemplate`'s `reuse` gives a role an existing person of the player's (never another player's, never `isSelf`), so standings, facts and tiers carry over. A ChatGPT story is never recast; its people are matched to the player's own only on a sure match (`matchByName`): the same first name, no different surname, the same pronouns and the same known kind of relationship, among the main and supporting cast and people from the player's own ChatGPT stories. Relationship kinds come from the phrase's head noun (`relationshipKind`: a boyfriend is a `partner`, "your best friend's brother" is nobody's).
- **Picked:** with a main cast, the pool prefers stories whose roles fit it (`fitScore` over 30 candidates), reordering only within the leading origin (a fitting seed never jumps a player's story).
- **Deleting a ChatGPT story** (`deleteStory`) deletes every recast whose roles or text involve the people that story brought in, started or not. Those people themselves are deleted only if no other story has them, as before: one recast into another started story is kept, and that story with them.
- **Logged** by code: `recast_ready`, `recast_repairing`, `recast_failed` (`reason`: `provider`, `invalid`, `moderation`, `timeout`), `recast_skipped` (`off`, `breaker`, `no_cast`, `no_fit`), `recast_expired` (with `attempts`: 0 means no worker ever claimed it), `recast_breaker_opened`. Ids, codes and counts only. `next_story_started` carries `recast` (boolean).

#### Duplicate people: one person, not two

Before recasting, every copied story minted its own people, so a player could hold two Ivos (one per story), each with their own standing, line, memory, facts and main-cast place, neither knowing about the other. `src/lib/services/life/merge-people.service.ts` (rules in `src/lib/life/duplicates.ts`, pure and tested), for players `MERGE_PEOPLE` (`admins` by default, `on`, `off`) and `LIFE_STATE` both cover.

- **Who is one person:** two of one player's non-self persons with the same name (any case, spacing ignored) unless their relationships to the player clearly can't be one person (`relationshipsCompatible`, over `relationshipKey`: the kind `relationshipKind` reads, else the phrase's head). Relationships fall in categories one person can move between (`RelationshipCategory`): **family** (parent, sibling, child, cousin, aunt, uncle, grandparent, in-laws…), **romantic and close** (partner, crush, ex, best friend, friend, roommate…), **work and school** (boss, coworker, classmate, teacher…) and **other** (anything unlisted: a neighbour, a stranger). One unknown or neutral ("someone"), the same kind, or the same category match: a recurring pool character who is your partner in one story and your ex in the next is one person. Never: family with anything else, or two kinds of relative (a sister and a mother; an in-law is its own kind); someone over the player at work or school (a boss, a teacher) with someone under them (an employee, a student); anyone at work or school but a peer with romance and closeness (a coworker or classmate does match a friend or a crush); `other` matches anything but family. Someone else's relative ("your ex's sister") is `other`, never the player's own; an ex-something is what they were ("your ex-boss" is work, "your ex-stepbrother" family), unless that was romance. Never: different pronouns (both said), two people cast in one story, two different imported contacts, the player's self, a ChatGPT story's real person with anyone who isn't one (they merge only with each other, as `matchByName` holds for new ChatGPT stories; a pair across is kept apart with `reason: chatgpt`), anyone cast in a story for two (the partner's character is renamed when they leave, and a person from before the story keeps beats from crossing), or across players. Several of one name that conflict (a sister Maya and a coworker Maya) are kept apart and logged as `people_merge_skipped` (`reason`: `relationship`, `pronouns`, `same_story`, `contact`); only those sharing the same known category (for family, the same kind of relative; for work and school, the same standing: peer, over or under) and pronouns are merged among themselves.
- **The survivor:** the one with the most recent standing change, else the most recently created, else the lower id.
- **Merged** in one transaction per group, the player's persons locked `FOR UPDATE` in id order and the group re-read under the lock: every reference to a duplicate moves to the survivor (`characters`, `person_standing_changes`, `person_facts`, `person_standings`, `person_relationships` re-sorted and deduplicated per pair, `motif_participants`, `plans.from_person_id`, `plan_people`, `storyline_sessions.next_focus_person_id` and `next_avoid_person_ids`, `story_recasts.assignments`, and person ids in `turn_surfaces.payload`). The survivor keeps its standing (or takes the group's newest if it has none), both histories of changes, the newest non-empty line and memory, every fact tidied (`tidyFact`) and deduplicated, the newest 30 kept; the higher cast tier, then `capPlayerMainCast`; its relationship to the player from the group's most recently active story (`newestRelationshipType`: the latest `last_active_at` of their stories' sessions, else when the story was made; one that says nothing never wins), so an ex wins over an older partner, and with anyone else its own unless it says nothing; and the group's latest `created_at`, so a ChatGPT story that brought any of them in still counts them as its own when deleted (`deleteStory`). A duplicate is deleted only once nothing references it (`referencesTo`), so no cascade takes anything; `PERSON_REFERENCES` lists every foreign key to `persons`, checked against the live schema by a test. Logged as `people_merged` (ids and counts). The beat history isn't rewritten: two histories of changes on one person may not add up to its standing.
- **Backfill:** `src/scripts/merge-duplicate-people.ts` (`--dry-run`: counts and ids only; `--limit N` players in id order; `--after <id>` to carry on past players whose duplicates are all kept apart, from the `lastUserId` a run prints; `--user <id>`), run by hand. Idempotent: a merged player has nothing left to find.
- **Going forward:** `copyTemplate` gives a role the player's own person (`findReusable`: the same rules, and only when every match could be one person, the one a merge would keep) when no recast already did, for pool stories only, and never with a ChatGPT story's real person: a ChatGPT story keeps its stricter `matchByName` (real people, matched only among those who matter), and a story for two never reuses; a person reused by name takes the role's relationship when it's a different kind (`relationshipKey`), since the new story is now their most recent; the same kind keeps its fuller wording. A guest's story claimed into an account is merged after the claim (`mergePeopleQuietly`, never failing it). Off, stories are copied as before.

#### The storyteller: which story is next

Unit 6 of the life build (`src/lib/life/storyteller.ts`, pure and tested; reads in `src/lib/services/life/storyteller.service.ts`). For players `STORYTELLER` covers (`admins` by default, `on`, `off`) and only where `LIFE_STATE` covers them too, `choose` (`next.service.ts`) hands the deck it read (60 candidates, the usual exclusions and order) to `pickNext`, with the story that just ended (its template's weight, the player's people in it, and who it was picked to repair, from the session that led to it) and the main cast with their standings and every standing change. Off, the pick is exactly as before.

- **Their own first**: a ChatGPT story or their side of a story for two goes first, as before (`chatgpt`, `duet`); the 90 s wait for one being written runs before any pick.
- **Repair** (needs `RECAST`): someone in the main cast is hurt when their closeness is 15 or more below its best, 2 of their last 3 changes moved them further away, their tension is 65 or more, or the last story's changes net (closeness + trust − tension) to −10 or less. The most hurt (by a score of those) with a story that has a role of their kind (`relationshipKind`) gets it, never the person the last story was picked to repair; nobody fits, no repair, and the premise keeps its own people. Recasting is told who it's for (`THIS STORY IS FOR THEM`, asked once more if it left them out, never failed for it).
- **Tension then relief**: after `heavy`, `light` then `twist` then unknown then `heavy`; after `light`, `twist` then `heavy` then unknown then `light`; after `twist` or unknown, no preference. Then players' stories before seeds, then fit for the main cast, then the deck's random order.
- **No two crises on one person**: after a heavy story, anyone of theirs who was in it is kept out of a next story that may be heavy (`heavy` or not yet judged) (`next_avoid_person_ids`; recasting never sees them), and a repair arc for someone just through a crisis is only ever a lighter story.
- **Remembered** on the session with `next_template_id`, in the same conditional write: `next_pick_reason`, `next_focus_person_id` (`set null` with the person), `next_avoid_person_ids`. The recast reads them only while `next_template_id` is still its template. A ready recast of the same story from an earlier ending is shown or started only if it casts the person it's for and nobody it must leave out. With the switch turned off, stored picks steer nothing and aren't reported. A ChatGPT story written later replaces the pick, as before, and is picked as `chatgpt`. The swap to another story already recast for an earlier ending is off for these players: the pick was made for now.
- **Weights**: `story_templates.weight` (`light`, `twist`, `heavy`) and `teaser` (one line naming nobody), judged by `story.card` (stage `card`, low effort, flex) after a pool or ChatGPT story is ready (`card.service.ts`), by hand for seeds (`SEED_CARDS`), and by `judge-story-cards` for older rows. A failure leaves them null: unknown weight, and the card falls back.
- **Teaser** (`next.teaser`, covered players only, never null for them): the recast's own line (`story_recasts.teaser`, written with the recast, kept only if `cleanTeaser` passes: lowercase, at most 70 characters, naming no role that stays and no person of theirs left out), else the story's card line, else the hook if it names nobody unmet (the people it was recast with and the other player of a story for two are met), else "something new is starting.".
- **Logged**: `storyteller_picked` (ids, `reason` as `repair:<person id>` or the code, `avoided` count). `next_story_started` carries `storyteller` (the reason code, never who).

#### Who's in your life: `GET /api/v1/people`

The player's people across all their stories, shown to them (unit 5 of the life build; `src/lib/services/life/your-people.service.ts`, rules in `src/lib/life/your-people.ts`). Read-only, nothing stored, for players `LIFE_SCREEN` (`admins` by default, `on`, `off`) and `LIFE_STATE` both cover; never a guest.

- **Who:** every non-self person of the player's met in any of their playthroughs (a participant in an event at or before that session's `playheadOrder`). The `main` tier is `yourPeople` (at most `MAIN_CAST_MAX`, the most recently seen; any over it, which the cap should prevent, are shown around you), `supporting` is `aroundYou` (at most 30, most recently seen first); `extra` and null are never shown. The tier names never reach the client.
- **Last seen in:** the title of the storyline of the most recently active session (`lastActiveAt`) that has met them.
- **Standing:** `standingOnScreen` (`src/lib/life/on-screen.ts`, the same rules as unit 3's `standing`): `cells` from `personStandings.closeness`, or `baselineFor` the relationship with no row (here `personRelationships` between the player's own person and theirs, since it isn't one story's); `moved` from the person's latest `personStandingChanges` row in any story.
- **Spoilers:** a `line` or memory naming the first name of anyone cast in any of the player's storylines (started or not) who isn't met in any playthrough is dropped (`unmetNames` over all of them, `withoutUnmet`).
- **Deleted stories:** a ChatGPT story's deletion (`deleteStory`) deletes the people only it had; anyone kept is shown only if met in a remaining playthrough. No table of its own, so nothing new for the purge cascade.

#### Your life: `playerLife`, `playerLifeChanges`, `lifeStoryLines`

The player's own character (unit 7 of the life build; `src/lib/services/life/your-life.service.ts`, rules in `src/lib/life/your-life.ts`), for players `LIFE_SCREEN` (`admins` by default, `on`, `off`) and `LIFE_STATE` both cover.

- **Two scales**, each 0–100 and never shown as a number: **mood** (low ↔ good) and **social standing** (`social`: out of it ↔ well liked). One `playerLife` row per player, as of `settledAt`; a new player has none and reads as the middle (50). The phone's battery stays the only energy, and there is no fail state.
- **Moved** by the consequence step, in the same call that moves standings: with "your life", the life prompt becomes `consequence.life.you` (`consequence.duet.life.you` in a story for two), which adds "How the reader is lately" after the standings (so every cache break in the user prompt is the life prompt's; its rules join the system prompt, steady for a covered player) and asks for `moodStep` and `socialStep`, nullable, mostly null. Steps are clamped to ±5 (`MAX_STAT_STEP`) and applied to the values as drifted to now (`recordLifeStats`), after the story's consequences and the standings, by the claim's winner, in their own transaction; each change is a `playerLifeChanges` row with the beat. No step, no row. It never runs without standings (a story with only the reader in it moves nothing). The beat never waits for it: consequences settle after the beat or alongside it (`SETTLE_ALONGSIDE`).
- **Drift** is worked out on read (`drifted`): halfway back to the middle every 4 days (`DRIFT_HALF_LIFE_MS`) from `settledAt`. Nothing runs to move them.
- **Words**, lowest first, one per fifth of the scale: mood `low`, `kind of meh`, `okay`, `good`, `really good`; social `out of it`, `a bit on the outside`, `in the mix`, `liked`, `well liked`. Written for 16+ readers, minors among them: light, no crisis language.
- **The beat writer** (`youForBeat`, read alongside the story's context, never throwing) gets one line once something is recorded: "## How the reader is lately / mood kind of meh, socially liked", then, for the bottom two moods, "keep this beat a little quieter, and let someone check in on them", otherwise "let it colour the beat lightly"; never named. In the user section after the playthrough and standings, so the system prompt and every cache break are unchanged.
- **The storyteller** reads `lifeStatsFor(userId)` (null when not covered or unreadable; never throws): the drifted scales, their words and `favoursReconnect` (social below 40, "a bit on the outside" or lower).
- **Timeline lines** (`lifeStoryLines`, one per playthrough, cascading with it): written with the ending page, whose prompt becomes `ending.summarise.life` (one extra `line` field in the same call, "you danced"), tidied (`cleanLine`) and dropped if it names anyone in the story the reader never met (`unmetNames` over the cast as of the playhead). Stories that ended before this get theirs from the backfill.
- **Shown** by `GET /api/v1/me/life` (`yourLife`), to accounts only (a guest gets `life: null`, as with People): cells, word and `moved` (the latest change in the player's latest playthrough, `playerLifeChanges.sessionId`) for each scale, the current story, and up to 50 finished stories newest first with their lines. Null when not covered.
- **Backfill** (`src/scripts/backfill-life.ts`, `--dry-run`, `--limit N`; `your-life.backfill.ts`): one `life.backfill` call per covered player with finished stories, shown their 20 newest ending pages (title, summary, key choices), picking a starting word for each scale (mapped inside that word's fifth: 15, 30, 50, 70, 85) and a line for each story without one. Lines and stats are written in one transaction after the call; stats only when the player has none (never over the consequence step's), so it's idempotent and a failure leaves nothing. Every story asked about gets a row, a null line when none could be kept, so it's never asked about (or paid for) again; the ending step does the same.
- **Guests:** the rows move with the guest; an account that already has scales keeps its own. Creating the row and a claim into the account take the same advisory lock (`lockPlayerLife`), so they never race on the one-row index.
- **Logged:** `your_life_failed` (`stage`: `turn`, `consequence`, `ending`, `read`, `storyteller`, `backfill`; ids and the error's code only).

### `storylineLinks`

Explicit connections between two storylines — `sequel`, `parallel`, `crossover`, `spinoff` — so relationships between stories are queryable rather than inferred from shared characters. A low-risk, standalone table; not yet used by any built feature (cross-storyline continuity is deferred), but no dependencies elsewhere in the schema, so it costs nothing to have in place early.

---

## Characters, relationships, and their evolution

### `characters`

A **per-storyline instantiation** of a `person` — "who they are in this particular story." Points to exactly one `persons` row via `personId`.

- `role` — `protagonist` / `antagonist` / `supporting`.
- `description` — storyline-specific framing.
- `voiceProfileOverride` — optional deviation from the person's canonical voice, scoped to just this storyline.

### `characterRelationships`

The **narrative, storyline-scoped** dynamic between two characters — how things stand at the _start_ of this particular story. (The structural relationship type itself lives on `personRelationships`.)

- `characterAId` / `characterBId` — the pair, scoped to one storyline. Same `CHECK`-constraint + unique-index pattern as `personRelationships`, scoped additionally by `storylineId`.
- `baselineDynamic` — closeness, tension, power balance at the story's outset.

### `relationshipStates`

How a relationship's dynamic **evolves** over the course of a storyline. Each row is a snapshot tied to the specific `event` that caused the shift — so you can reconstruct "what was this relationship like at any point in the story" by finding the latest state at or before a given point in the narrative. Populated by the pipeline whenever an event meaningfully changes how two characters relate.

---

## The canonical timeline

### `events`

The actual beats of the story — an append-only canonical timeline.

- `narrativeOrder` — the order beats are _presented_ in. Deliberately separate from `occurredAt` (when it really happened, if known), since a good story doesn't have to unfold in strict chronological order — it can compress, reorder, or flash back. **Convention: seed initial events at 1000, 2000, 3000...** so a later mid-story insert can take an unused gap value (e.g., 1500) without renumbering everything after it. `(storylineId, narrativeOrder)` is unique, so a collision fails loudly rather than leaving two beats to order arbitrarily.
- `title` — a short label, for scanning/display (a timeline view, a heading) — not the narrative prose itself.
- `description` — the actual story content, shown to the user and fed to the LLM as narrative context.
- `stakes` — what's at risk, why this beat matters. Mostly a generation-steering signal fed back into the LLM (to guide escalation/resolution of tension), not necessarily shown to the user as its own field.
- `origin` — `extracted` (from the initial message pipeline) or `conversation_generated` (added because the user steered the story through a decision). This is the mechanism that makes conversation-steering traceable.
- `triggeredByTurnId` — for `conversation_generated` events, points to the exact `storyTurns` row (the decision) that caused this beat to be added to canon.
- `generationRationale` — a short, LLM-generated explanation of _why_ this beat was created. Explicitly **not** a pointer to raw source content — Bramble never persists raw messages, so there's nothing to point back to. This is the model's own reasoning, generated as part of the same call that produced the event.

### `eventParticipants`

Many-to-many join between `events` and `characters` — which characters were involved in which beats.

---

## The choice-driven interaction loop

This replaced an earlier freeform "chat" design once it became clear the actual interaction model is decision-based: the LLM presents narrative content plus a set of options, and the user picks one — not a typed conversation.

### `storylineSessions`

One **playthrough** — the user interacting with a storyline through the decision interface, possibly across multiple sittings. Distinct from `storylines` the same way `characters` is distinct from `persons`: the storyline is the persistent story; a session is one scoped instance of engaging with it.

- `lastActiveAt` — touched whenever the user answers a turn. This is what makes "the session went idle" detectable: nothing asks a user to end a session, they just stop, so idleness is inferred by a sweep over `WHERE lastActiveAt < now() - <threshold>` rather than declared. Deliberately denormalised — it equals `MAX(storyTurns.respondedAt)` for the session, but deriving it would mean joining and aggregating every session's turns on every sweep. Distinct from `updatedAt`, which changes whenever the row does, for reasons the user may have had nothing to do with.

- `ending` — the notebook's ending page (`StoredEnding`: title, two-sentence summary, key choices as `{ turnId, label }`, story nights, people met), written once after the ending turn by `writeEnding` from the playthrough alone. Null until then. Key choices are the answered beats the model named; when it names none the reader made (the ending beat, say), up to three of the reader's own choices, first to last, stand in with the labels they tapped, rather than the page being thrown away.
- `endingAttempts`, `endingAttemptedAt` — the lease on writing `ending`. Three things start a write: the turn route after the ending's response (`after()`), any read of the ended session while `ending` is missing (`sessionResponse`, also via `after()`), and the five-minute `ending-sweep` for sessions ended over five minutes ago. Each claims an attempt first with one conditional UPDATE (`claimEndingAttempt`: no ending, fewer than 5 attempts, none in the last 2 minutes), so the app's every-2 s reads across both web pods make one model call between them, and an attempt cut short by a deploy is picked up again two minutes on. Inside an attempt a transient failure (a timeout, the provider busy, a 5xx or dropped connection) is tried once more. After 5 attempts nothing tries again and the session says `endingStatus: 'unavailable'`. A failure logs `ending_write_failed` with the session id, the attempt, what started it and the error's code (and the provider's status), never its message.
- `nextTemplateId`, `nextSessionId` — once ended, the pool story offered next (chosen once, so the card and the story match) and the playthrough started from it (so starting it twice starts it once).
- `replyDueAt`, `replyDueKind` — someone in the story replies later, in real time (the story texts you, `pauses.ts`). Set by `answerTurn` when the answered beat has `replyLater`: `soon` is 30–90 minutes on, `tonight` 2–4 hours, `tomorrow` the next local day near the reader's usual hour (the median hour of their beats over a week, within 10:00–20:00, from their push device's time zone), and anything landing 22:00–09:00 moves to 09:00–09:30. Until then `/turn` refuses with `409 REPLY_PENDING` and spends nothing. The five-minute `reply-sweep` writes the reply as the next beat once it's due (not in the reader's quiet hours, and only with battery), and sends `reply_arrived`. Cleared whenever a beat is written (`openTurn`), so a reader who asks once it's due gets it, and the sweep then has nothing to do.
- `episodic` — the playthrough is told in episodes (`src/lib/services/generation/story-phase.ts`): four of about five beats, each ending somewhere in its beats 4–6 when its moment lands, on a hook, with a break in the app before the next; the fourth ends the story with its real ending, so the story is still 16–24 beats. Decided once, by `startNextStory`, when a pool or ChatGPT story starts while `EPISODES` covers the player (`startsEpisodic`; never a story for two, and the first story isn't a pool story), so flipping the switch never changes a story mid-way. False for everything else, including every playthrough from before episodes. An episodic story ignores `storylines.targetBeats`: its bounds are per episode (`episodePlan`).
- `standingsBackfilledAt`, `standingsBackfillAttemptedAt` — when the standings backfill read this playthrough (a ChatGPT story's) into life state, set with what it wrote, and its lease. Null for every other story (see Life state).
- `endedAt` — when the story's ending was written; null while it is going. Set in the same transaction as the ending turn, so an ended session always has one. An ended session is never written to again: `/turn` returns its ending for free, and the ending cannot be answered.

Nothing marks a session as "already summarised." Deduplication happens at the storyline level instead: if `arcSummaryGeneratedAt` is newer than the most recent event, there is nothing to recompute and the sweep skips it.

### `storyTurns`

One **decision point**. Created when the LLM presents a beat and its options; updated in place once the user answers.

- `turnOrder` — sequencing within a session.
- `headline` — the one-sentence hook shown above everything else. Nullable only because turns written before it existed have none.
- `narrativeContent` — what you do or feel at this decision point. On turns without a headline, the whole beat.
- `free` — written without spending energy: the first beat of a story begun from an ending. Still battery-gated; the energy count skips it.
- `isEnding` — the story's last beat. It has no choices and is never answered. At most one per session (a partial unique index).
- `replyLater` — `soon`, `tonight` or `tomorrow` when the story pauses after this beat: the reply to whatever the reader answers comes later (`storylineSessions.replyDueAt`). Null for nearly every beat. The server chooses the beat (`pausesAllowed`, since 2026-11-29; before that the model only proposed one, and almost never did) and the model writes someone going quiet and picks the delay; it's kept only when `pausesAllowed` held when the beat was written: the reader is in the rollout (`PAUSES_ROLLOUT`), the story isn't their first, they've played at least six paid beats in the last 24 hours, no beat of theirs paused in that time, and the story is still `open`.
- `episode`, `endsEpisode`, `episodeHook` — in an episodic playthrough, the beat's episode (1–4), whether it ends that episode, and the hook it ends on (one lowercase line, at most 80 characters, `cleanEpisodeHook`); null, false and null everywhere else. The turn writer (`turnPromptFor` with the episode part: `turn.episode`, or `turn.episode.more_surfaces` with an email and a boarding pass; its schema adds `endsEpisode` and `episodeHook`, so other stories send the model exactly what they did) says where the beat is: before an episode's beat 4 it may not end it, on beats 4–5 it may when the moment lands, and on beat 6 the server ends it whatever the model said (`beatEndsEpisode`). An episode's last beat has choices like any other; once it's answered the session is at a break (`SessionView.episodeBreak`) until the next beat is asked for. The fourth episode follows the story's ending rules instead, and never sets `endsEpisode` (a check constraint keeps it off endings). A beat that may end an episode never pauses (`replyLater`), as one that may end the story doesn't, so a break and a pause never fall together.
- `selectedChoiceId` — nullable; filled once the user picks. `null` on an ordinary turn means it is still awaiting a response. A partial unique index on `(sessionId) WHERE selected_choice_id IS NULL AND NOT is_ending` allows **at most one open turn per session**, which makes "present the next beat" a get-or-create rather than a convention: a retried or duplicated request returns the turn already awaiting an answer instead of opening a second one.
- `respondedAt` — when the user answered.

**When a choice's consequences are settled** (`advanceSession`, `src/lib/services/generation/turns.service.ts`): `POST .../turn` writes the next beat and settles every owed choice (oldest first, each within its lease and attempt budget, `TURN_DEADLINE_MS` each, no caller signal, kept alive past the response by `after()`). The reader waits for the beat alone, never the settle. By default the settle starts once the beat is back. With `SETTLE_ALONGSIDE` (`admins` by default, `on`, `off`) covering the reader (the role `assertMayPlay` already read; with a beat already open, only `on`), it starts once the beat's model call is being made instead (`onGenerating`, after every refusal and early return in `generateTurn`): its reads overlap only the model's wait, and its timeline writes wait until the beat is written (`writeAfter`), so the beat reads the same canon, takes the same locks and is inserted exactly as when the settle came after it; consequences land seconds sooner, usually before the reader has read the beat. Only the turn's own bookkeeping (the lease, a released or abandoned attempt) is written meanwhile, on the answered turn's row, which the beat never touches. A beat that fails after its model was asked still lets the settle write; one returned without a model call (already open, an ending) settles after it, as before. Refusals (`SIGNUP_REQUIRED`, `RATE_LIMITED`, `REPLY_PENDING`) come before anything is settled, as before. The 90 s lease covers the wait for the beat (capped at 60 s). A failure is logged as `consequences_later_failed` and never reaches the beat. In a story for two the settle's crossings are queued after the beat, as before, once each and in order.

Note: `storyTurns.selectedChoiceId` and `turnChoices.turnId` reference each other. In practice this means a multi-step write: insert the turn (with `selectedChoiceId: null`), insert its `turnChoices` and `turnSurfaces` in the same transaction, then `UPDATE` the turn once the user picks — not a single atomic row.

### `turnChoices`

The options attached to one `storyTurn` — `label`, `description`, `reply`, `orderIndex`.

- `reply` — nullable; the exact text the reader sends by picking this choice, when the choice is a text to someone in the scene (a DM on a DM beat, and on an email beat their answer to the email: only the `more_surfaces` writer is told a reply can answer an email, so every other writer's rule that a reply is only ever a text stands, word for word). Null for an action (a call, putting the phone down) and for every choice written before replies. The playthrough the next beat reads says `You texted: …`, or `You wrote back to the email: …` for an email beat's (`SessionContext.repliedByEmail`). Generated turns get it from the model; the scripted beat 1s write it by hand (the words inside each `Text back: "…"` label).

- `act` — nullable `jsonb`: what picking the choice does in a phone app, `{ type, surface }` (`src/lib/phone/acts.ts`), where `surface` is the **position** among this turn's stored surfaces of what it acts on. tab writes `bank_pay` and `bank_decline` (on a stored tab request), soon `calendar_accept` and `calendar_decline` (on a stored `calendar_invite`), each at most once, by one function for every app (`actsFor`); anything else the model wrote is stored as null. Read back through `readAct`, which turns the position into the index among the surfaces that resolved and drops an act whose type this build doesn't know or whose surface was skipped or isn't its kind, so `PublicChoice.act` always points at a surface in `TurnWithChoices.surfaces`. Null on nearly every choice. **Applied by being picked**: `answerTurn`'s guarded UPDATE of `selectedChoiceId` is the whole write for tab, which reads the picked choice's act back. An act that writes something (soon's: the plan) is applied in the same transaction, in a savepoint (`applyChoiceAct`, `src/lib/phone/apply-act.ts`; soon's handler in `src/lib/phone/soon/answer.ts`), only on the answer that made the turn answered, so a retried answer can't apply it twice and a failing act never fails the answer. Sent only to an app that shows phone apps; null to any other. See docs/api-reference.md, "Choices that act in an app".

### `turnSurfaces`

The **story surfaces** a turn plays out on — texts arriving on a lock screen, an email, a boarding pass. A turn has none (text only), one, or several, ordered by `position`.

- `type` — `'imessage_notifications'`, `'email'`, `'boarding_pass'`, `'dm_messages'` or `'bank_transaction'` (phone apps), and later the calendar's. A `bank_transaction` (`src/lib/surfaces/bank.surface.ts`) stores `kind` (`received`, `sent`, `request`, `purchase`), `characterId`/`personId` (someone met; null for a purchase) or `merchant` (a purchase's place), never both, `amountCents` (1–10,000), `note`, `what` and `eventLabel` (tickets), `planId` (the plan in soon a ticket is for, or null; `src/lib/phone/tab/tickets.ts`), `clockTime`, `dateLabel`. Plain `text`, not an enum, for the same reason as `sourceSurface`: a new kind of surface is a code change, never a migration. An email stores its sender as `fromCharacterId`/`fromPersonId` (someone met) or `fromName` (a place), never both, and is shown with `fromPerson` (the person looked up from `fromPersonId`, or null for a place); a boarding pass names no one.

Which kinds the beat writer is offered is `receivableSurfaceKinds` (`src/lib/surfaces/receivable.ts`): texts for everyone; an email and a boarding pass too when `MORE_SURFACES` covers the player (`admins` by default), the app asking can show them (`clientShowsMoreSurfaces`: any iPhone build, `MIN_IOS_BUILD_FOR_MORE_SURFACES` = 1) and it isn't the first story (onboarding plays that on the phone alone) or the next story's free first beat (the app lands it on the phone). An email's sender must be met on the page, so a story-for-two partner who can text before being met can't email; a beat that pauses keeps its pause only on texts. The beat writer is one writer built from parts (`turnPromptFor({ episode, kinds })`): the base, the episode rules and fields in a story told in episodes, and the rules and fields of each `SURFACE_GROUPS` group offered. Its name is composed: `turn.generate` or `turn.episode`, then `.more_surfaces` when an email and a boarding pass are offered and `.phone_apps` when DMs are (so eight writers today, e.g. `turn.episode.more_surfaces.phone_apps`). The `phone_apps` group's rules are in the user section (after the playthrough), not the system prompt, so with DMs alone the system prompt and cache breaks are the usual ones. With the group offered it is the same story and cache breaks, a schema with the email and trip fields between the texts and the narrative, and a system prompt whose "Surfaces:" section sends a beat through the phone or the desk whenever it plausibly can, keeping a plain beat for moments in person. Otherwise it is `turnPrompt`, word for word as before. `beat_played` records the beat's `surface` (`none` or the type) and `more_surfaces` for everyone.

- `version` — the version of that type's payload, so one type's fields can change without rewriting rows.
- `payload` — `jsonb`, that type's own fields, validated by its schema in `src/lib/surfaces` on write **and** on read. A row this build cannot read is skipped, never thrown.

A surface has no headline or narrative of its own: those belong to the turn, which has them whether or not anything is shown on a surface. People inside a payload are stored as ids (`personId`, `characterId`), never names, and resolved when the turn is read — so renames reach old turns, and a sender can only be someone in the cast.

Distinct from `storylines.sourceSurface`, which records where the imported conversation came from. A storyline imported from iMessage can play a beat as an email.

#### Phone apps: the phone's history is the turns

The phone is a phone with apps (texts, DMs, soon the calendar; the bank next), and the apps keep the player's whole life across stories. That history is **not stored anywhere else**: `GET /api/v1/me/phone/dms` (`src/lib/services/phone/dms.service.ts`, rules in `src/lib/phone/dms.ts`) reads every `dm_messages` surface on the player's own sessions, groups them by `payload.personId` (people are per player and outlive stories), and adds the reply the player sent from each (`turnChoices.reply` of the chosen choice). So a story for two is only ever the player's own side, a deleted story (a ChatGPT story deleted in ChatGPT, the account) takes its DMs with it, and nothing can disagree with the story. A message naming someone the player hasn't met by that session's playhead is left out (`unmetNames`, as for standings). Unread is derived: the thread's newest message is theirs, on a beat not answered yet.

Who gets them is `PHONE_APPS` (`admins` by default, `on`, `off`; `src/lib/phone/rollout.ts`), an account (never a guest), outside the first story and the next story's free first beat, **and** the asking app's build (`MIN_IOS_BUILD_FOR_PHONE_APPS` in `src/lib/api/client-version.ts`): the `phone_apps` group's gate in `receivableSurfaceKinds`. Only then is the writer `turnPromptFor` composes given the group (`turn.generate.phone_apps`, `turn.episode.more_surfaces.phone_apps`, …): a DM section in the user part and `dm_messages` added to `surfaceKind`, so everyone else's prompt and schema are exactly as before. A beat of DMs can pause like texts, and its reply comes in DMs from the same sender (`pausedConversation`): the paused DM beat records that the app could show DMs, so the reply sweep, with no request, trusts it and re-checks `PHONE_APPS` and the account; a request for the reply says for itself, and anything that no longer holds puts the reply on texts. An app below that build is sent a DM as `imessage_notifications` from the same person (`withoutPhoneApps`, in the views).

#### tab: the bank is the turns too

tab (phase 2) has **no ledger table**. A transaction is a `bank_transaction` surface on one of the player's own beats, and a request is paid or declined by the act of the choice picked on its beat (`turnChoices.act`). `GET /api/v1/me/phone/tab` (`src/lib/services/phone/tab.service.ts`) reads every such surface with the picked choice's act, and `tabLedger` (`src/lib/phone/tab/ledger.ts`, pure) folds them: from `STARTING_BALANCE_CENTS` ($241.60, the same for everyone, once), money in when its beat was written, money out when its beat was written or, for a request, when it was answered with `bank_pay` pointing at it; a debit takes at most what the balance holds, so it never goes below $0. A request is `open` until its beat is answered, then `paid` (`bank_pay`) or `declined` (anything else). Why derived rather than stored:

- **Atomic and idempotent by construction.** Paying is picking the choice: the answer's one guarded UPDATE, already self-reconciling on a retry. There is no second write to lose, repeat or race.
- **It can't disagree with the story**, and deleting a story (a ChatGPT story deleted in ChatGPT) or the account takes its money with it through the cascades the turns already have (users → sessions → turns → surfaces and choices), giving the balance back. No new table, so the purge test needs nothing new.
- **The same shape as DMs** (`dms.service.ts`): only the player's own sessions (a story for two is their side), only people met (a transaction whose words name someone unmet by that session's playhead is left out of the activity, though its money still counts).

The cost is a read over the player's bank surfaces (bounded at 5,000) on each `GET` and on each beat written with tab on offer, to tell the model the balance (`TurnVars.tabBalanceCents`) and to fit the beat to it: `fitToBalance` writes whatever the reader pays (a send, a purchase, a request) no bigger than the balance, drops it at $0, and never puts a request on an ending (which is never answered). Drafts go through the same fit, so a streamed amount is the stored one. Content is held by the server as well as the prompt: an amount over $100, a missing note, or a note, merchant or ticket line naming drinking, gambling, debt or money stress (`isEverydayMoney`) drops the surface, and the beat plays without it.

tab is in the `phone_apps` group with DMs (`SURFACE_GROUPS`), so it has the same gate (`PHONE_APPS`, an account, not the first story or the next story's held beat, `MIN_IOS_BUILD_FOR_PHONE_APPS`) and the same writers: its fields (`bankKind` … `bankWhen`, after the trip fields, before the narrative) and an `act` on each choice (`none`, `bank_pay`, `bank_decline`) join the phone-apps schema only, and its rules (with the balance) follow the DMs' in the user section, so the system prompt and every cache break are the usual ones and every writer without phone apps is byte for byte what it was (`writers-unchanged.test.ts`). Money is sent only to an app that can show phone apps: any other is sent the beat without it and every act as null (`withoutPhoneApps`, `choiceView`). A tab beat never pauses. A ticket (a `purchase` with `what` or `eventLabel`) is linked to its plan in soon by `planId` on the payload (`src/lib/phone/tab/tickets.ts`): to the plan in the same playthrough on the day its label says, made by the decision on its own beat, or naming the same thing; never one on another day, nor one of two as close. Linked whichever is stored second (`withTicketPlans` as the beat is written, `linkTickets` as a plan is), and read back with the plan (`plan: { id, title, date }` on tab's entries), so a deleted or declined plan shows none.

#### soon, the calendar: `plans` and `planPeople`

soon (phone apps, phase 3) is the first phone app with a table of its own, because a plan is state no single beat holds: it is made by one beat and lives on a real date. One row per plan (`plans`), with who it's with in `planPeople` (`planId`, `personId`; both `on delete cascade`).

- `userId`, `storylineId`, `sessionId`, `turnId` — whose, and the story, playthrough and beat that made it; every one `on delete cascade`, so deleting a story (or a ChatGPT story's content, or the account) deletes its plans.
- `source` (`plan_source`): `consequence` (a decision made it) or `invite` (a `calendar_invite` answered). `status` (`plan_status`): `planned` (a decision's), `accepted` or `declined` (an invite's answer), `past` once its day has gone by in its own zone (set by the calendar's read, `markPast`, once, and kept for life). A declined invite is kept, never shown.
- `title`, `place`, `note` (an invite's), `fromPersonId` (an invite's sender, `on delete set null`).
- `localDate` (date), `localTime` (`HH:MM` or null), `timeZone` (the IANA zone it was worked out in: the player's, or `UTC`), `approximate` (true when the player's zone wasn't known), `startsAt` (the instant, when there is a time). Kept exactly so a later version can start a story beat on the plan's day.
- An invite's answer is stored once (`idx_plans_invite_turn`, partial unique on `turnId` where `source = 'invite'`); a decision's plan once per playthrough, title and date.

**Real dates, worked out in code** (`src/lib/phone/soon/dates.ts`). The model never does date arithmetic: the writer and the consequence step say which words were used (`today`, `tomorrow`, `weekday` + which, `in_days` + how many, `date` + day of month and maybe month) and `resolveWhen` turns them into a local date in the player's zone, against when the beat was written (an invite) or the choice was answered (a decision). A plain weekday is the next one strictly after today ("saturday" on a saturday is a week away); dates are counted on the calendar, so daylight saving can't move a plan to another day.

**Where plans come from.** A `calendar_invite` surface (`src/lib/surfaces/calendar-invite.surface.ts`, in the `phone_apps` group: offered with DMs and tab, by the same gate; its fields come after tab's in the phone-apps schema, its rules after tab's in the user section, and `calendar_accept`/`calendar_decline` join the same `act` enum) carries the resolved date, the sender and who's going (only the cast the writer was shown: people met), and the beat's choices carry `act`s; `calendar_accept` writes an `accepted` plan, `calendar_decline` a `declined` one, in a savepoint of the answer's transaction, so a failing act costs only the plan, never the answer; an invite answered after its day has gone by adds nothing. A beat with an invite never gets consequence plans: its answer is the plan. And the life consequence step grows a `plans` part (`consequence.life.plans`, `.duet.life.plans`, `.life.you.plans`, `.duet.life.you.plans`, built by `lifeConsequencePromptFor`) for a player `PHONE_APPS` covers, with an account, outside the first story (`consequencePlanGate`); its rules go at the end of the user section, so the system prompt and cache breaks are the life prompt's own, and every other decision gets exactly the prompt it had (`unchanged.prompt.test.ts` pins the fingerprints of every other prompt). The plans are stored after the story's consequences commit, by the claim's winner, in their own transaction, with only people met by the decision's playhead; a failure is logged (`soon_plans_failed`) and never costs the story anything.

**The calendar** (`GET /api/v1/me/phone/soon`, `src/lib/services/phone/soon.service.ts`, rules in `src/lib/phone/soon/calendar.ts`): the player's own plans on their own playthroughs, never declined ones, the month's, coming up and earlier, a past plan from an ended story `faded` with its story's title. A plan whose words name someone in its story the player hasn't met is left out (`unmetBySession`, shared with DMs). Empty for a guest or a player `PHONE_APPS` doesn't cover. The desk's wall calendar reads the same route.

**Acts, one mechanism** (`src/lib/phone/acts.ts`): each app's act types, what stored surface they act on and what resolved one they fit are one entry in `APPS`; `actsFor` keeps a written act only when its surface was stored, and `readAct` re-points a stored act at the resolved surfaces. An act that writes something when picked (soon's) has a handler in `apply-act.ts`, run in a savepoint of the answer; tab's needs none.

#### post: the laptop's inbox is the turns

post, the laptop's mail app, shows the reader's past emails from earlier stories beside the email on the beat. Like the phone's history it is **not stored anywhere else**: `GET /api/v1/me/post` (`src/lib/services/post/post.service.ts`, rules in `src/lib/post/post.ts`) reads the newest `email` surfaces on the player's own sessions, newest first, at most 50, each with whether the player answered it (the chosen choice had a `reply`). The same rules as DMs: only the player's own side of a story for two, a deleted story or account takes its emails with it, and an email naming someone not yet met in its story (in its `from`, subject or body; never its own sender) is left out (`unmetBySession`, shared with the DM history). Empty for a guest and for a player `MORE_SURFACES` doesn't cover.

---

## Backstory and continuity

### `contextEntries`

Unstated backstory the raw data implies but never explains — "they had a falling out in 2019," "she just moved to a new city." Fed to the LLM as background it should know but not necessarily state outright.

- `characterId` — nullable. `null` means the entry applies to the whole storyline; set means it's specific to one character.
- `source` — `inferred` (pipeline guessed it during initial extraction), `conversation_generated` (pipeline inferred it during a later session), or `user_provided` (the user stated it directly).
- `triggeredByTurnId` — for `conversation_generated` entries, the specific turn/decision whose choice caused this backstory to be inferred. Mirrors `events.triggeredByTurnId`.

### `motifs`

Recurring references, inside jokes, and callbacks — owned by the **user**, not any one storyline, since a running joke belongs to the people, not to one story about them.

- `label` — short name (e.g., "the lasagna incident").
- `description` — more detail.

### `motifParticipants`

Many-to-many join between `motifs` and `persons` — whose joke this is (can be one person's individual quirk or shared between several).

### `motifOccurrences`

Tracks every place a motif actually surfaces — which storyline, and optionally which specific event. This is what lets a callback in a new storyline point back to where the joke first appeared.

---

## Architecture decisions — resolved and deferred

Everything below was raised during the schema walkthrough. Resolved items are already reflected in the tables above; deferred items are known gaps, intentionally left for later since none of them block MVP and all are additive (new tables/fields, not restructuring).

### Resolved

- **`tone` stays `text`** — LLM-generated and LLM-consumed, no user-facing picker.
- **`failureReason`** added to `storylines` for debugging failed generation.
- **`arcSummary` recomputation is session-based** — triggered when a session goes idle, checked against `conversation_generated` events since the last `arcSummaryGeneratedAt`.
- **Gap-based `narrativeOrder` numbering adopted** (1000, 2000, 3000...) — an insert-logic convention. Uniqueness on `(storylineId, narrativeOrder)` _is_ a schema constraint; the gap size is not.
- **No raw message persistence.** Raw/selected messages are passed to the LLM transiently during generation and never stored. `sourceRefs` was renamed to `generationRationale` (the model's own reasoning) as a result.
- **`sourceContactRef` format** — a one-way hash of phone/email, never the raw value.
- **`contextEntries.source` gained `conversation_generated`**, and `triggeredByTurnId` was added for lineage — mirroring `events`.
- **`relationshipType` split out** into the persistent `personRelationships` table, separate from the storyline-scoped `baselineDynamic`.
- **Canonical-ordering `CHECK` constraints** added to both `characterRelationships` and `personRelationships`, so the database — not just app convention — rejects reversed-duplicate pairs.
- **Interaction model restructured** from freeform chat (`conversations`/`messages`) to decision-based (`storylineSessions`/`storyTurns`/`turnChoices`), matching how users actually interact with the LLM.

### Deferred (revisit later; all additive, none block MVP)

1. **Surface-keyed voice profiles + splitting `sourceContactRef` into its own table** (`personContactRefs`), to support a person reachable via multiple surfaces (phone _and_ email). Deferred as too complex for MVP.
2. **A dedicated `generationJobs` table** (job type, status, error, timing, FK'd to `storylines`), once background re-sync/regeneration is actually built. `storylines.status` + `failureReason` cover the one-shot MVP case.
3. **`stakes` → resolving-event link** — a way to mark which later event resolves the tension introduced by an earlier one. Revisit if cross-event arc coherence becomes a real quality problem.
4. **Confidence score on `inferred` `contextEntries`** — only matters if inferred backstory is ever surfaced to users as fact rather than fed silently to the LLM.
5. **Embeddings (pgvector) for `contextEntries` / `motifs` retrieval** — relevance-based selection instead of including everything in a fixed order, once volume makes "just include all of them" impractical.
6. **Denormalized `currentDynamic` field on `characterRelationships`** — a fast, single-row read for "current relationship state," avoiding a join through `relationshipStates` + `events` on every read. Worth adding only if this becomes a frequently-loaded UI element (e.g., a badge shown on every card) rather than an occasional detail-view lookup.

---

_Generated from the schema design conversation covering Bramble's Drizzle/Postgres data model._
