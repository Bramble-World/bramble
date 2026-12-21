# Bramble — Application-Level Invariants

`reference.md` explains what each table means. This file lists the rules the
**database cannot enforce**, which the application must therefore guarantee
itself. Every entry here is something Postgres will happily let you violate.

Each rule notes how it fails, so it's clear whether a bug would be loud or
silent. The silent ones are the dangerous ones.

---

## 1. Privacy — the product-level rule

**Message content is never written to a long-term store.** It is held encrypted
in Redis for at most 30 minutes, readable only by the extraction worker, which
deletes it when done. OpenAI receives the transcript to perform the
extraction. Postgres holds only the model's retelling — storylines, people,
events — and an `imports` row with no message content in it. This is the
product's central claim, not an implementation detail.

- `events.generationRationale`, where there is one, holds the model's _own
  reasoning_, never quoted source text. The consequence stage stopped writing it
  (2026-11-25); older generated events keep theirs.
- **Surface text is generated, never imported.** A `turn_surfaces` notification
  or email is a line the turn model wrote for the story, in a met character's
  voice or a place's — it
  is shown to the reader, so it must never be a message lifted from the
  transcript. The turn model never sees the transcript, which is what keeps this
  true; anything that ever gave it raw messages would make it false silently.
- `persons.sourceContactRef` is a **one-way hash** of whatever identifies a
  contact: the client's per-person pseudonym (`c_…`) for Mac imports, and a raw
  handle only for lab/CSV input. Writing the raw value would look identical to
  the database.
- **Identity is the handle, never the display name.** `sourceHandle` is described
  to the model as "the exact name this person sent messages under", so what comes
  back is a display name — and hashing it merged a Lauren and an Ollie, each
  labelled "Person A" in a separate conversation, into one `persons` row. The
  name is now only a key into the transcript; extraction maps it to a handle
  itself, and only when the transcript is unambiguous (one handle per name, one
  name per handle, no placeholders). A model's `existingPersonId` never outranks
  a handle, because a misrecognition must not be able to merge two humans.
- **Existing name-derived refs will not match new imports.** Nothing migrates
  them — the old value was a hash of a name and the new one is a hash of a
  pseudonym, and there is no way to recover which was which. Local test data
  should be re-imported rather than repaired.
- **The import path carries no real contact details at all.** The Mac replaces
  phone numbers and emails with keyed pseudonyms (`c_…`) before sending, and the
  API accepts only `me` or that shape — an allow-list, because a deny-list for
  "looks like a phone number" has to anticipate every international format and
  the cost of missing one is a real number reaching a column.
- **Nothing on the import path is logged**: not request bodies, not Redis
  values, not decrypted transcripts, not extraction prompts or outputs. The job
  payload is exactly `{ importId }`, because a queue stores its payloads and
  shows them in a dashboard, which would outlive the ciphertext's 30 minutes.
- **The transcript is encrypted with a key Redis access alone cannot reach.** A
  per-import data key encrypts the transcript; a master key held in a separate
  secret encrypts the data key. Associated data binds each ciphertext to
  `importId:userId`, so a blob cannot be replayed into another import or
  account.

- **A reborn answer is checked before it is kept, and its text goes nowhere but
  OpenAI and `reborn_answers.text`.** The safety check runs first; a flagged
  answer is never written (and removes the earlier answer to that question), and
  a check that can't run keeps nothing rather than storing it unchecked. The text
  is never logged, never in analytics, and never in an error's message or cause:
  the route's catch-all would send it to the logs and Sentry. `safety.ts` logs
  only the kind of failure. Stories written from answers must never quote them.
- **A typed reply is checked before it is kept, and its words go nowhere but
  OpenAI and `turn_choices.reply`.** `POST .../answer` with `text`
  (`answerTypedTurn`) sends the words to OpenAI's moderation first, outside
  any transaction; flagged (`care` or `blocked`) or not checked (an error, a
  timeout), nothing is written: no row, no answer, no event with the words.
  Passed, they are the turn's answer (`turn_choices.typed`) and reach the
  story model only quoted on one line (`renderTypedReply`). The words are never
  logged, never in analytics (`reply_typed`: outcome, a length bucket, the
  surface type and the beat's order; `held` for care and blocked alike),
  never in an error's message, `fields` or cause (a 400 says which rule, never
  what was typed), and never in Redis: the throttle counts flags under the
  player's id and nothing else. The log line for a flag is
  `{"event":"reply_held","kind":…}` with no id. The consequence step is told
  never to write a fact about the player (`player_canon`, `person_facts`)
  that rests only on them (a prompt rule: **fails silently**), and they are
  never passed word for word to the other side of a story for two (§3): what
  happened may still shape it, in the model's words. A failed save is caught
  and thrown on as a fixed `InternalServerError` with no cause, logged as
  `typed_reply_write_failed` with the database code only, because a failed
  query's error quotes its parameters; for anything else that slips through,
  `handleError` logs a failed query scrubbed (`describeQueryError`) and
  Sentry's `beforeSend` drops its `params` (`scrubQueryErrorEvent`,
  `query-error-scrub.ts`). A reported story shows the team the reporter's
  typed replies, marked as typed (`review-reports show`), as `/privacy` says.
  Moderation fails closed: in production with no key or in fake mode every
  reply is `unchecked`. The words may hide nothing: tag characters only as the
  England, Scotland and Wales flags (escaped in prompts otherwise), at most
  one variation selector and four combining marks a grapheme, and at least one
  visible character. Guests can't type.
  `typed-replies.routes.integration.test.ts` scans every column of every table
  and every log line for a sentinel after a care, a blocked and an unchecked
  reply.
- **A pool story goes to other players only once it is `ready`.** The writer
  (`pool.rewrite`) replaces identifying details and may decline; the check
  (`pool.check`) rejects any identifier or quote that survives, and anything
  about minors, abuse or self-harm, and scores quality (4 and up only); then the
  whole text goes through moderation. Nothing declined or rejected by the
  writer, the check or moderation keeps its content. Two refusals of a story
  that was already `ready` do keep it, so a mistake can be put back: one the
  team pulls after a report (`reported`), and one the audience audit retires
  (`adult_life`, below). The pool lane logs ids, attempts and outcome codes,
  never an error, because a failure's cause can carry the answer.
- **A pool story fits the audience, and is offered only to players it's
  written for.** The audience judge (`story.audience`, `audience.service.ts`)
  sees only the written story, never the answer or what ChatGPT sent, and
  returns two codes: `fits` or `adult_life` (the player holds adult-only life:
  their own wedding, a pregnancy, a mortgage, a household's lease, a business),
  and who "you" is written as (`you_pronouns`). A pool story judged
  `adult_life` is rejected (in the pool job, before it is ever `ready`; by the
  audit, after); a player's own ChatGPT story never is, and only its
  `you_pronouns` is kept. `choose()` and a re-read of an already chosen next
  story offer a pool story only when its `you_pronouns` is null or the
  player's own (`writtenForYou`), unless nothing written for them is left.
  Its logs carry ids, verdict and pronoun codes only. **Fails:** silently: a
  story judged wrongly, or never judged (`audience_checked_at` null: the arc
  sweep and `judge-pool-audience` fill it), is still offered.
- **What ChatGPT sends goes nowhere but OpenAI and `chatgpt_contexts`, and
  not for long.** `write_my_story` (`/api/mcp`) moderates it first and keeps
  nothing flagged. The pool job writes its story (`personal.rewrite`, which
  keeps the names it was given; `personal.check`, which rejects only on
  safety, minors, abuse or self-harm, and a story that quotes what was sent;
  moderation), then deletes
  the context whatever the outcome, so a finished story is the only copy. A
  link ChatGPT wrote (`POST /api/v1/stories/from-chatgpt`) is a note of up to
  eight situations: `chatgpt.situations` sorts it, dropping anything sensitive or
  too thin, and only the situations it keeps are stored, each as a
  `write_my_story` context; the note itself is never stored. Never logged (the
  routes' request log reads no body), never in analytics (outcome codes and
  counts only), never in an error.
- **A story report is codes, never words.** `story_reports` holds the reason
  code and which beat; there is no free-text column and the route has no such
  field, because what a reader would write is about the story. The alert (a
  Sentry warning), the log line and `story_reported` carry ids and codes only.
  `review-reports show` is the one place the team reads a player's story, and
  only that reporter's copy of the story they reported (the privacy policy says
  so).
- **tab's money is the player's alone, and never leaves as numbers or words.**
  tab's balance and transactions (`bank_transaction` surfaces and the acts of
  the choices picked on them) are read only from the player's own sessions, so
  a story for two never shows one side's money to the other, and never for a
  guest. Analytics carry the transaction's kind, whether the balance fitted it,
  how many choices act, and how a request was answered: never an amount, a
  note, a merchant or a name. `tab.integration.test.ts` holds the reads.

**Fails:** silently, and as a privacy breach rather than a bug. Nothing detects
it. Worth an explicit check in code review of anything touching the generation
pipeline.

**Asserted, not trusted:** `import-runner.integration.test.ts` runs a real
extraction and then scans every column of every table in the schema for a phrase
that only ever existed in a message — rather than the handful of columns anyone
would think to check — and proves the scan itself is not vacuous.

---

## 2. Pair ordering — sort before writing

`personRelationships` and `characterRelationships` each carry a CHECK that
`aId < bId`, so the same pair can't be stored twice in reversed order.

```ts
const [a, b] = [personOneId, personTwoId].sort();
```

**Fails:** loudly. `violates check constraint "chk_person_relationships_order"`.
The database catches this one — it is listed here only so the sort isn't
mistaken for optional.

---

## 3. Cross-scope integrity — the silent class

Every foreign key in the schema is single-column, so **no FK enforces that two
related rows belong to the same parent.** Composite foreign keys would fix this;
they were considered and declined as too heavy for MVP. That decision moves the
burden here.

| Rule                                                                            | What can silently go wrong                              |
| ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `characters.personId` and `characters.storylineId` must belong to the same user | a storyline cast with another user's person             |
| `characterRelationships.characterAId/BId` must belong to its `storylineId`      | a relationship spanning two storylines                  |
| `eventParticipants.characterId` must belong to the event's storyline            | a character credited in a story they aren't in          |
| `personRelationships.personAId/BId` must belong to its `userId`                 | a relationship joining two users' contacts              |
| `relationshipStates.relationshipId` and `.eventId` must share a storyline       | a state change attributed to an unrelated story's event |
| `motifOccurrences.eventId` must belong to its `storylineId`                     | a callback pointing at the wrong story's beat           |
| **`storyTurns.selectedChoiceId` must be a choice whose `turnId` is that turn**  | a turn recording an answer that was never offered       |

**Fails:** silently, every one. These produce plausible-looking rows that are
wrong. The last is the most likely to bite, because it is the only one on the
hot write path.

A typed reply (`turn_choices.typed`) is a choice too, and keeps the last rule
by construction: `answerTypedTurn` writes it for the turn it answers, under
that session's lock, and answers with its id in the same transaction. It is
never a choice offered: `choiceBelongsToTurn` skips typed rows, so its id is
refused as a `choiceId` on any turn, its own included.

Mitigation: do these writes through service functions that take the parent and
derive the children, rather than accepting both ids from a caller.

**The story pool crosses players only through templates.** A pool story
(`story_templates`) is never a storyline another player reads: it is copied into
the player's own rows by `instantiateTemplate`, which makes every person,
character and event under that player's `user_id`. The only link from a copy
back to the pool is `storylines.template_id`, `on delete set null`, so nothing a
player plays depends on, or reveals, the author. A template's content is written
from an answer and checked for identifiers before it is `ready`; nothing else
of the author's is ever read when one is offered.

**A `chatgpt` story is never in the pool.** It is written for its `user_id`
from what that player's ChatGPT sent, and keeps real names, so `choose()`
offers it to that player only (`ownFromChatGPT`) and the pool query excludes
the origin outright. `chatgpt.integration.test.ts` holds this.

**A side of a story for two is one player's, too.** A `duet` template is
written for its `user_id` with the other player cast by the first name they
gave; it is offered to that player only and excluded from the pool like
`chatgpt`. The two sides share nothing but the `duets` row: neither player's
rows are ever read to write or show the other's side. Before an account is
deleted, `forgetDuetPartner` renames them on the other side, everywhere in it,
so no deleted player's name stays in anyone else's account.
`invites.integration.test.ts` holds this.

**Only what the other character would know crosses, and only as a beat.**
On a duet side the consequence step says, per beat, whether the other
player's character would know it (`partnerKnows`); those are queued for the
other side (`duet_crossings`, owned by the receiving player) and reach it
only as that side's next beat, written by its own turn prompt to open with
texts from the crossing player's character. Never the source beat's text, a
choice, or anything typed; never into an ending; one per beat, at most three
waiting (the oldest dropped), none to a side that has ended or been quiet
three days. A side not started holds them and opens with the newest. When a
player leaves, everything queued from their side is deleted. Every other
story's prompts are unchanged byte for byte. `crossings.integration.test.ts`
holds this.

---

## 4. Conditional columns — nullable, but required in some states

`users.clerkId` and `users.email` are nullable **only for a guest**. That one is
enforced: `chk_users_account_identity` requires both on any row that is not
`isGuest`, and `chk_users_guest_expiry` requires a guest to have an expiry. Code
reading a `PublicUser` must still handle `null` for both, because a guest is a
user like any other on every route that takes one.

Nothing ties these columns to the state that makes them meaningful.

| Column                             | Must be set when                               | Must be null when            |
| ---------------------------------- | ---------------------------------------------- | ---------------------------- |
| `storylines.failureReason`         | `status = 'failed'`                            | any other status             |
| `events.triggeredByTurnId`         | `origin = 'conversation_generated'`            | `origin = 'extracted'`       |
| `contextEntries.triggeredByTurnId` | `source = 'conversation_generated'`            | `inferred` / `user_provided` |
| `storyTurns.respondedAt`           | `selectedChoiceId` is set                      | `selectedChoiceId` is null   |
| `storyTurns.setAsideAt`            | the reply sweep set the beat aside             | `selectedChoiceId` is set    |
| `turnSurfaces.payload` fields      | per `type` + `version`, see `src/lib/surfaces` | —                            |

**Fails:** silently. A `failed` storyline with no reason, or an answered turn
with no timestamp, reads as valid. A surface payload that no longer fits its
type's schema is skipped on read, so the turn plays as text rather than failing
— which also means nobody notices.

**A set-aside turn** (`setAsideAt`, pauses.ts) is unanswered and stays so: it
is never the open turn (the partial unique index and `getOpenTurn` exclude it),
never answered (`answerTurnGuarded`), and never in the story told (history,
`assembleSessionContext`, the phone apps' lists, `/world`'s latest beat, episode
and beat counts). Its row stays, so its battery, `beat_played`, plans and reports
stand, and it goes with the account like any turn; a crossing delivered on it is
re-queued in the same transaction, since it was never seen. Setting aside locks
the session before the turn, as answering does. A new
reader of a session's turns must filter `setAsideAt IS NULL` unless it is
counting what was spent.

**A shelved or dropped playthrough** (`storyline_sessions.shelvedAt`,
`droppedAt`: the season swap, next.service.ts) is never the player's current
story: `currentPlaythrough` (`/world`'s `current`), your-life's latest session
and the push sweep's latest beat skip it, and the reply sweep and the push
sweep's `replyOwed` skip it, so a reply owed on a shelved season waits for it to
be resumed (when it's the first beat). A shelved season hasn't ended (CHECK
`storyline_sessions_shelved_not_ended`). A resumed one can be the
`nextSessionId` of two sessions, so a reader of "the session that led here"
orders by `createdAt` and takes the newest. A new reader of a player's "current"
or "latest" session must skip both. Nothing is written into or answered in a
shelved or dropped playthrough: `advanceSession`/`generateTurn` refuse it before
the model call, and `openTurn` and `answerTurn` again under the session's lock
(`assertSessionCurrent`, 409 `STORY_NOT_CURRENT`), which `openTurn` now always
takes, so a beat written while the season is being shelved is never saved or
charged; `resumeOrStart` refuses to resume one.

**A morning text** (`replyDueKind = 'morning'`, morning-text.ts) is a reply
owed that is never a pause: it never shows as `waiting`, never refuses a beat,
never silences anyone (`waitingOn`) and never holds the story open. A `/turn`
before it's due drops it (`dropMorningTextNotDue`, then `morningOnRequest` in
`generateTurn`), and taking the player's own story at the break drops it too.
Written, it is free (`free`, and `assertMayPlay(…, { spends: false })`): it must
never spend battery. It does wait for some (set no sooner than the next point
back, and held by the reply sweep at 0%), since the app has nothing lit to open
at 0%. It is set only with nothing owed in the playthrough, between beats or
with the beat the sweep read still open and unanswered (`setMorningText` takes
the session's lock and checks again in its UPDATE), never for a guest, and
never from a story-for-two partner's character. A beat left open is set aside
for it exactly as for a pause's reply (above: `sweepAction`, `setAside`, never
refunded, out of history and context, `SetAsideLostError` if answered
or come back to since the sweep read the session: `openTurn` reads both again
under the lock), and never a story's first beat or a beat the sweep wrote
(`storyTurns.writtenBySweep`, set when it's written, whatever became of its
notification). A player with it, answering it, or reading the story (`GET /world`,
`GET /sessions/{id}`) before it's due drops it: it's never written after they
came back on their own. A `follow_up` repeats what went unanswered in its own
beat (put there by the server, verbatim, under the model's new message: never
left to the model), since the set-aside beat is in no history. Its notification never names
anyone, and says "a reply", "a new text" or (DMs) "a new message" only when the
beat written opens with its sender's message. A dropped one clears
`morningTextDueAt`, so only one that landed counts toward the day's one.

**A held notification** (`storyTurns.pushHeldUntil`, `pushHeldMessage`;
reply.sweep.ts, since 2026-12-08) is set only on a beat the reply sweep wrote (a
pause's reply or a morning text) whose `reply_arrived` waits for the reader's
play window, and both are set and cleared together. The beat is written on
time; only the notification waits. It's taken off the beat before it's sent
(so one reply is announced at most once, and its `push_sends` row is still
what says it went), and dropped, never sent, once the reader has been back
since the beat was written: answered or set aside, the session's
`lastActiveAt` or `lastSeenAt`, or any push device's `lastSeenAt` after it.
While one is held the push sweep's "story waiting" holds back (`replyOwed`),
and the morning text never sets that beat aside (`writtenBySweep`, as for
any beat the sweep wrote). The message is one of the fixed wordings, never a name or a line
of story.

**When a notification goes** (push.policy.ts): no notification the server sends
goes between 00:00 and 08:00 where the player is, except a `story_ready` for a
request made in the last 30 minutes (they're up). No moment is ever aimed
later than 23:50 (`LATEST_MOMENT`), so a sweep always finds it before the
floor. `reply_arrived`,
`story_waiting` and `battery_back` go at a good moment, the player's play
window (`nextGoodMoment`), or without one 09:00–22:00 as before; a failure
reading the window is no window. The play window is read from
`storyTurns.respondedAt` only (beats the player answered), so a beat the server
wrote while they were away never moves it.

These _could_ become CHECK constraints later — e.g.
`CHECK ((status = 'failed') = (failure_reason IS NOT NULL))`. Worth doing if any
of them actually drifts.

---

## 5. Write-path obligations

**Answering a turn is three writes in one transaction:**

```
UPDATE story_turns  SET selected_choice_id = …, responded_at = now()
UPDATE storyline_sessions SET last_active_at = now()
UPDATE storyline_sessions SET playhead_order = <next beat above it>
```

`lastActiveAt` is denormalised — it equals `MAX(storyTurns.respondedAt)` for the
session — and exists so the idle sweep is one indexed scan instead of a join and
aggregate over every session's turns. **Forget to touch it and a session looks
idle while someone is actively playing**, so the arc summary recomputes
underneath them.

One exception: taking a shelved season up again (the season swap,
`resumeShelved` in `next.service.ts`) sets `lastActiveAt` with no answer, so the
resumed season is the player's `current` story at once (it is ordered by
`lastActiveAt`) rather than the story that just ended.

**Forget the third and the playthrough's view of its own story freezes.** Every
later turn is then generated against the same history, the reader never advances
past the opening beat, and nothing errors — the story simply stops moving while
continuing to produce plausible turns.

**Creating a turn is several steps, because `storyTurns` and `turnChoices`
reference each other:**

1. insert the turn with `selectedChoiceId: null`
2. insert its `turnChoices` and its `turnSurfaces`, in the same transaction
3. later, `UPDATE` the turn when the user picks

There is no single atomic row for a turn-with-choices. A turn committed without
its surfaces reads as a reaction to nothing, so surfaces go through
`sessions.writer.insertTurn` with the rest, never on their own.

**A surface sender must be a met, non-self character.** The column holds any
id; `surfacesFromModel` is what checks the model's sender against the cut cast
the model was shown. Skip it and a text can arrive from someone the reader has
not met yet — the same leak the playhead exists to stop. An email's sender is
the same check (`fromCharacterId`), or a place named in `fromName`, never both;
an email naming a sender the reader can't get one from is dropped, not turned
into a place.

**A choice's act is applied by being picked, and only there.** tab has no
ledger: a request is paid when the choice whose `act` is `bank_pay` (pointing at
that request's position) is the turn's `selectedChoiceId`, and the balance is
folded from the surfaces and those picks (`tabLedger`). So the answer's guarded
UPDATE is the whole application, atomic with it and idempotent on a retry.
**Never write money anywhere else** (a balance column, a second table updated
on answer): it would be a second copy that can disagree with the story, double
on a retried answer, and outlive a deleted story. An act is stored only by
`tabActsFor`, against the surfaces actually stored (a request that survived its
checks and the balance), and read only through `readAct`, which re-points it at
the surface's index as resolved or drops it.

**tab's balance never goes below $0.** What the reader pays is written no
bigger than the balance when the beat is written (`fitToBalance`, for the
stored beat and its drafts alike), and the fold clamps every debit again, for
two stories written at once or a story deleted under later spending. A request
is never written on an ending, which is never answered.

**An email or a boarding pass only reaches an app that can show it.** The
writer is offered them only through `receivableSurfaceKinds` (both
`MORE_SURFACES` and `clientShowsMoreSurfaces`, never the first story), and its
schema then has the kinds; every other caller gets `turnPrompt`, whose schema
can't express them. A new gated kind goes through the same function. DMs and
tab (the `phone_apps` group) likewise, and on the way out too: an app that
can't show phone apps is sent a DM as texts, a `bank_transaction` not at all,
and every choice's `act` as null (`withoutPhoneApps`, `choiceView`), so it is
never offered an act it can't show.

**Every user needs exactly one `isSelf` person.** The partial unique index stops
a _second_ one, but nothing creates the first. Provision it when the user is
provisioned. Guests are: `createGuest` writes the self person (named "You") in
the same transaction as the row. Clerk-provisioned accounts still are not —
extraction and the seed create it — so code must not assume an account has one:
code that needs it calls `ensureSelfPerson(tx, userId)` (`persons/self.ts`),
which makes it race-safely (insert, do nothing on the one-self index, read
again), as starting a pool story and setting the player's own pronouns
(`PUT /api/v1/me/pronouns`) do. A guest claimed into an account that has a self
person is merged into it (`guests.claim.ts`), the account's own pronouns kept
when set and the guest's taken otherwise; into one that has none, the guest's
simply becomes the account's, pronouns and all.

**Moving a guest into an account touches every table with a `user_id`.**
`USER_OWNED_TABLES` in `guests.claim.ts` lists them, and a test compares that
list with the live schema. A new table with a `user_id` that is not added there
is rows silently left on a guest that is then deleted — and they go with it.
Swapping the self person also re-sorts `person_relationships` (the CHECK in §2)
and re-points `characters.personId` and `motif_participants`.

**Life state never costs a story its consequences.** `person_standings`,
`person_standing_changes` and `person_facts` (how each person sees the player,
kept across stories) are written by the consequence step only after the story's
own consequences have committed, in a transaction of their own, and only by the
caller that won `claimConsequences`, so a retry never records a decision twice.
A failure there is logged as `life_state_failed` (ids and codes only) and
dropped. Only people shown to the model move, never the player's own person, a
step is clamped to `MAX_STEP`, and every change to a standing is logged with the
beat that caused it, its deltas being what really moved. `LIFE_STATE=off` gives
every player exactly the consequence prompt from before life state existed.
The beat writer reads it too, and the same holds there: a failure reading it
is logged and the beat is written with the usual prompt, so life state never
costs a player a beat either. It never shows the writer words naming someone the
reader hasn't met (`withoutUnmet`): standings are written by a step that sees
the whole timeline, and the beat writer must not get ahead of the playhead.
Like every story row, life state is the player's alone (§3): it is never read
into another player's story and never reaches analytics.
The standings backfill (`backfill-standings`, run by hand) only reads the
player's ChatGPT stories and writes life state: never a story, its turns or its
playhead, and never any other story. It never touches a standing the live
consequence step has changed (checked again under the row's lock), writes only
the player's own people, and writes everything for a story in one transaction
with the mark that it ran, so a failure leaves nothing.
Drift (closeness lost by someone in the main cast while unseen) is worked out
on read by one pure function (`driftedCloseness`), and every reader of a
standing, prompt or screen, goes through it, so none disagree. It never runs a
job, never takes anyone below their relationship's baseline − 10, more than 15
below where the last choice left them, or below where they already are, and is written down (a `drift`
change, then the decision's change on the drifted value) only by the
consequence step when they're next seen, so the log still adds up.
What the player is shown of it (`standing`, `remembered`;
`src/lib/services/life/on-screen.service.ts`) is closeness as a 10-cell bar, the
`line` and the `memory`, only for people met in their current story, and only
words that name nobody they haven't met. Trust, tension, the 0–100 numbers and
facts never reach a response (the views test forbids the keys). A failure
reading it is logged and the field left off, so it never costs a response.

**A dealt life is fiction, drawn by us (the life game).** A life's facts come
from `drawLife` over our own ingredient lists; the one model call
(`life.deal`) is sent only the draw and writes only wording, and `sheetFrom`
never takes a fact from the model. Nothing about the player (name, email,
their stories) is in that prompt. The ingredient lists hold the content rules
(the character is 16 at the start: nothing sexual about them or anyone under
18, no self-harm or eating disorders, invented employers, brands and people;
`ingredients.test.ts`), a real place is only ever described neutrally or
fondly, the prompt repeats the rules, and the written sheet passes
the moderation check before it is stored. A hometown is always in the United
States. Analytics for it (`life_dealt`, `life_rerolled`, `life_started`) carry
the tier, the re-roll count and whether a guest, never a name, a place or a
word of the sheet; logs carry ids and reasons only.

**A player lives one life and holds one open deal.** `lifeInProgress` (a
session on a storyline with a `life_sheet`, not ended, not dropped) is checked
under the player's row lock by dealing and starting, `idx_life_deals_open`
allows one unstarted deal per user, and a re-roll is a guarded update on
`rerolls_used` (`chk_life_deals_rerolls`, 0–2), so two taps use one. The guest
claim keeps both true when two users become one (`makeRoomForGuestLifeGame`),
and takes the account's row lock too (`lockPlayer`, the guest's row first, then
the account's; nothing takes them the other way round), so the account being
dealt or starting a life can't interleave with it.

**The life that starts is the one the player saw.** A re-roll rewrites the
sheet under the same deal id, so `startLife` and `rerollDeal` take the
`rerollsLeft` the app was showing and refuse (`DEAL_CHANGED`) when it isn't
the deal's now; start checks it under the deal's row lock, which the re-roll's
write also needs.

**A life's stage only moves at its break, and its clock never leaves the stage.**
`storyline_sessions.stage` is written only by a beat asked for with `how` at a
break (`generateLifeTurn`); every other beat's date is capped at the stage's
last day (`stageEndsOn`) and paced (`paceUntil`), so a beat's age is always one
of its stage's. The date is the server's: a writer's jump is cut back to what
the stage can spare and kept, never refused for its size, so no life stalls at
a stage's edge (the one exception is a jump written for an adult while the
character is 17, `jumpOutranAdulthood`). `jump_months` is the time between the
stamped dates, never what the writer asked for. A break spends nothing until it is left: `advanceLife` throws
`StageBreakError` before `assertMayPlay`.

**A life ends only with an answer, only once, and only by the rules.** The one
writer of `ended_at`, `ending_turn_id` and `life_end` on a life is `endLife`,
guarded on `ended_at IS NULL`, in the transaction that stores the outcome (or
`finishLifeIfDue` when the last beat's outcome was given up on). The reasons
are `old_age` (the beat marked `last`), `health` and `accident`, decided by
`earlyEnd` from facts the server holds: never under 18, never for a guest
(`mayEndEarly`), never on a life's first disaster, and never from a reply the
player typed. Whether a disaster is fatal is the server's roll alone
(`disasterIsFatal`), kept on the beat (`life_marks.fatal`); the outcome writer
is told and has no field to say it with. No writer can end a life, and nothing
is written into a life that has ended.

**The age a life ends at is the server's secret.** `life_final_age` is rolled
once (guarded on null), read only by `play.service.ts`, and is in no view, no
prompt before the last situation, no log and no event.

**Only the server kills.** `deathDue` decides; the writer is told. There is no
field by which a situation or an outcome can make someone die, and
`markCastDied` only ever sets `died_at_age` once, on a character of the
session's own storyline. Someone dead never sends, is never `involves`, and is
never a guest's. Never the last person living, and never in a situation that
is already something else (`situationTaken`): a first or opening beat, a
crisis, a fork, the twist's reveal, a turning point (may or must) or the last
beat.

**An account with a life in progress is sent no story's notification, and
none is recorded as sent.** The block is the account's (`lifeInProgress`):
`sendToUser` refuses, and the push sweep decides the same before it claims a
`push_sends` row.

**A finished life's page never says an unrevealed twist, and never a bar's
number.** `composeLifeEnding` checks every field against the twist's tells
while `twist_revealed_at` is null and writes again; views send bars as cells.
The twist's own text is in no view, revealed or not.

**A player with a life is sent two notifications.** `battery_back` and
`life_waiting`, fixed words, never a name. `sendToUser` enforces it for every
caller; the sweep never reads a story's reply or crossing for a life.

**The story game never reads a life as a story.** Every sweep, backfill and
"next story" path filters on `storyline_sessions.stage IS NULL` (or
`isLifeSession`), and `life-endings.routes.integration.test.ts` runs each
against an ended life.

**A dealt life never invents the story game's stats.** `setStartingBars`
writes the four bars only. The row it has to create for a player without one
is `source: 'deal'`, which `storedStats` and the backfill's `owedFor` read as
no stats; the backfill writes over a `deal` row's mood and social and over
nothing else.

**A life is only for builds that play lives.** Every life route starts with
`assertClientPlaysLives`; anything else gets a 404. A life's session is never
written as a story: `generateTurn`, `advanceSession` and `workOutConsequences`
hand it to the life's own pipeline (`play.service.ts`) before a story's prompt,
pause, morning text, episode or canon is read.

**A life's beat tells an older build nothing new.** `age`, `date`, `jump` and
`result` are added by `turnView` only when the route says the client plays
lives (`ClientSurfaces.lives`) and the turn has an `age`; `POST .../answer`
waits on the outcome and adds `result` under the same two conditions;
`character` on `/me/life` and `life` on `/world`'s `current` are read only for
such a client. A story's turn has no `age`, so no story response changes for
anyone (`life-play.routes.integration.test.ts` pins the old key lists).

**A life does not exist for a client that doesn't play lives.** Every session
route and both storyline routes start with `assertSessionForClient` /
`assertStorylineForClient` (404 for a life when the client is below the gate,
the Mac app, or says nothing of itself), and `/world` reads
`currentPlaythrough` with `lives: 'never'` for them (and `'first'` for a
client that plays lives, so its life is never hidden by a story). Every read
that spans an account's sessions takes a `Reading` and filters with
`storiesOnly` for them: People, a person's standing, texts, DMs, tab, soon,
post and the story game's `/me/life`. So an older build on the
same account can never be sent, write or answer a life's beat, whose content
rules are a life's, not a story's.

**Nothing a life writes is stored or sent unchecked.** A beat and an outcome
are each written whole, then run against the twist's tells (until
`twist_revealed_at`) and through moderation read by the character's age at the
beat after its jump (`lifeContentRejection`); only what passes reaches
`openTurn` or the outcome's transaction, and a life's stream sends no draft
before then. Moderation that can't run throws, and fails closed in production.

**The twist is revealed once, by a beat the server allowed, and always in the
end.** `revealsTwist` counts only where `mayRevealTwist` said it may and the
beat trips the twist's play tells; `twist_revealed_at` is set in that beat's
transaction with `coalesce`, so it is never moved. Until it is set no stored
or sent part of the life may match the play tells (`twist-play-tells.ts`,
which match a statement of the secret, never a common word). It is set by the
end of stage 2 whatever the writer does (`twistRevealDue`), so the guard never
lasts a life. The guard never costs an outcome: one that keeps stating the
twist is stored with those words replaced (`withoutTwist`).

**A beat is never stamped younger than it was written for.** A jump written
to reach 18 that the cap held under 18 is rejected (`jumpOutranAdulthood`),
and the writer is told the oldest age the beat can carry before it writes.

**An outage is not a failed outcome, and abandoned is final.** A life outcome
whose moderation check couldn't run has its attempt taken back
(`takeBackConsequenceAttempt`), apart from the forgiven-tries count. Once a
life's outcome is abandoned nothing starts another attempt
(`workOutConsequences`) and a late write's claim fails
(`claimConsequences(..., { unlessAbandoned: true })`). A story's late result
is still kept, as it always was.

**A roll is counted only once its answer is saved.** `rollForAnswer` returns
the roll and tracks nothing; `trackRoll` runs after the transaction commits.

**Who the character is into is decided by a picked choice, once.** Only
`decideInto`, in the answer's transaction, writes `life_into`, from the mark
on the choice that was picked, guarded by `life_into IS NULL`. No model output
after the choice can set or change it, and a typed reply carries no mark.

**A life's beat is never written while an earlier choice is owed.**
`settleLifeOwed` settles oldest first and throws at the first it can't;
`generateLifeTurn` refuses when `findTurnsOwedConsequences` is not empty. An
abandoned outcome is not owed. A settle cut short by our own time limit gives
its attempt back twice per choice (`FORGIVEN_SETTLE_TRIES`); after that it
counts, so every owed outcome is settled or abandoned in a bounded number of
tries and a life can never be stuck behind one.

**Typing never beats picking.** A typed reply in a life is rolled on
`typedOdds`: the riskiest offered risk, the lowest tilt among those choices,
no gift. Its words are never read to choose odds.

**One roll per answered choice, made by the server.** `rollForAnswer` runs in
the answer's transaction, after the answer is known to be the first, and its
write is guarded by `roll IS NULL`; a repeated answer rolls nothing. The seed
is fresh randomness, stored with the tier. The model marks a choice's stakes
before the choice and is told the tier after it: it never sets odds or a tier.

**A life's bars move by at most five a beat, and agree with the roll.**
`fitToTier` clamps what the model wrote to ±`MAX_STAT_STEP` and to the tier
before anything is stored; the write is one transaction under the consequence
claim, so it happens once. The stored `outcome` is the applied steps (after the
0–100 clamp), so the result on the wire always matches the bars. The bars never
drift, and a life never writes `mood`, `social` or `settled_at`.

**A life's clock only moves forward.** `advanceClock` never returns an earlier
date, and `advanceLifeClock` updates the session only where the stored date is
not later. Age is derived from `life_started_on`, never counted up.

**Nothing in a life runs on the real clock.** Its people never drift by real
days: `driftPeople` gives anyone cast in a life no tier, structurally, not by
their `castTier` happening to be null.

**A fork is the server's call, and its pick is for good.** A beat is a fork
only when `forkDue` said so before it was written; `readFork` ignores a writer
that calls one on its own. The picked option's fact is added to `life_facts`
with `fork: true` in the answer's transaction, once (`keepForkFact`), and
`capFacts` never drops it. A hint never carries a digit, a percent or odds
(`tidyHint`), and neither `hint` nor `fork` is in a view for a client that
doesn't play lives (`choiceView`, `turnView`). **A due fork never stays due
because of how it was written**: a faulty one is written again, told why;
after the last write a bad hint is dropped and the fork kept (its pick is
still recorded), and one whose options can't be used is given up and its slot
marked used (`life_fork_spent`, `forksUsed`). Only a writer that wrote some
other kind leaves the fork due.

**`group_messages` never reaches a client that doesn't play lives.**
`surfacesFor` runs every surface through `withoutLifeSurfaces` unless
`client.lives`, the texts inbox has no `groups` key for them, and the group
thread route is 404. A group's senders are always the life's cast.

**The bank and the money bar agree, through one function.** `moneyMove` is
the only place a money step becomes cents or cents become a step. A bank
surface that moved money decides the bar's direction; an outcome's money step
writes exactly one ledger entry (`outcome.moneyCents`, written with the
outcome under the consequence claim, so once). **The balance is negative
only while the money bar is empty (`statCells` 0), and never under
`overdraftFloorCents(stage)`**: an outcome that ends with the bar off empty
clears any debt in its own entry (property-tested over random lives,
`money.test.ts`). On a bank beat the bar's reason is the bank's word, and
`withBankStep` keeps every tier's rules (table-tested, four tiers × in/out).

**A life's cast only grows through `admitJoiners`.** Two a stage, fourteen in
all, never a name already in the life; counted again under the outcome's
lock. Nobody joins without an age, and nobody whose name or relationship
states the twist.

**Who is a child or a minor in a life is structured, never read from free
text alone.** Every cast member has a kind and a birth (`life_kind`,
`born_at_age`): from the outcome writer's schema for a joiner, from the
deal's own fixed words for the dealt cast (`dealtCast`). The relationship's
words correct the kind (`correctedKind`): words that say child always make a
`child` (and someone joining under them at the character's age or older is
not admitted at all, never let in as `other`), and a spouse or partner is
`partner`, never `family`. Every romance-marked choice
is checked by `romanceRefusal` before a beat is kept, against the person it
says it is toward (someone in the life, or someone outside it
by the age given): never a `child`, never `family`, never a minor for an
adult character, never an adult for a minor character. A choice that names
nobody in the life (an outside age, or nothing) also has a structured
backstop, from the beat's own fields (who its surface is from, and each
choice's `involvesCharacterId`) and never from names in its words: it is
refused when a `child` of the life sends on the beat or is who any choice on
it involves, and when there is at least one sender and every sender is
someone the age rules forbid. Otherwise a mark that says
nobody is dropped, never refused, and never sets `into`. An outcome can only
change a kind to `partner` from `friend`, `work` or `other`, and from
`partner` to `other`; never from `child` or `family`. Ages follow the life's
clock.

**A writing thrown away is always explained to the next write**, in the
server's words, and nothing that was written is quoted into a prompt's
explanation or a log.

**No debit takes the balance under the floor in force when it is written.**
A balance left under a floor that later shrank is never corrected by an
entry. Whenever an outcome writes a debit, its result says money went down.

**A beat written past the 18th birthday is never kept.** Every write is told
the latest date and oldest age; an overshoot is thrown away, one further
write is always told the exact limit, and if it still overshoots the beat
fails (free, retryable).

**Closeness in a life fades by life-years only.** `fadeLifePeople` reads the
life's date and `life_seen_on`, never the real clock; it is idempotent per
date (`life_faded`), and never takes anyone under their floor.

**Every new word a life writes is checked.** `lifeBeatWords` is the one list
of a beat's words (hints, facts, group names and messages, email, bank notes,
invite titles, trip fields) and is what both the twist guard and moderation
read; an outcome's words include each joiner's name, relationship and
description. A field added to the life's schema is added there.

**The second handoff's fields are a life's, and a lives build's, only.**
`members`, `drifted`, `changed`, `kind`, `sinceYear`, `age`, `quiet`, `texts`,
`together`, `revealsTwist`, `twist.revealedAtAge`, `twist.line` and a tab
entry's `category` are sent only where `clientPlaysLives` is true and only
for a life. The fact readers (`cast-facts.service.ts`) return null for a
story, for any other client and on any failure, and a view given null sends
exactly the keys it sent before (`life-fields.views.test.ts`, and the "an
older build" tests in `life-play.routes.integration.test.ts`).

**A person's birth date, fade and join age never leave the server.** The
views send `age` (a whole number on the life's clock, never over 100),
`sinceYear` and `quiet`; `born_at_age`, `joined_at_age`, `life_faded` and
`life_seen_on` are in no view.

**A child under 12 sends nothing in a life.** `textsYet` is the one rule
(`CHILD_TEXTS_FROM_AGE`). A beat that has such a child send a text, a group
message, an email, money or an invite, or puts them in a group, is never
stored that way: it is rewritten (once more than the budget when they sent
something on the last write), or kept without their part, and a beat left
with no surface has no `reply` and no `act`. A child whose
age is unknown counts as too young.

**Nobody the player has not met is said to have drifted, or is quiet.**
`metInLife` is the one reading of who has been on screen (a joiner, a
`life_seen_on` after the start, or an outcome's `seen`); `driftSaidOn` and
`castFacts` both go through it. The dealt cast still fades unseen.

**A person's `kind` never says more than the words shown while the twist is
sealed.** `castFacts` sends `family` or `child` only when the relationship the
player reads is itself that tie, until `twist_revealed_at` is set.

**Drift is said once per spell of being unseen.** `driftSaidOn` never returns
someone who already has a drift row since they were last seen, so no later
result repeats it; it is stored on the outcome, so a retried answer says the
same. It is never a push or an analytics event.

**The reveal fields never carry the stored twist.** `twist.line` is the
reveal beat's own outcome line (words written once the twist was out, which
went through the life's moderation); the sheet's `twist.label` and
`twist.text` stay on the server.

**"So far" is only what the player was shown, and never the sealed twist.**
`character.soFar` reads `life_facts` alone, which only a fork's pick and a
stored outcome write, and passes every line through the twist's tells while
`twist_revealed_at` is null (`soFar`); a line that fails is left out. It is
worked out on read: no model call, nothing kept.

**No new free text is written for these fields.** `moneyCategory` is an enum,
`changed.relationship` is the `castChanges` relationship the twist guard and
moderation already read (`outcomeWords`), and the short deal labels are
hand-written ingredients.

**A consequence attempt takes back only its own lease.**
`takeBackConsequenceAttempt` matches the lease it was handed.

**A dealt character's facts stay in the life.** `life_facts` and `life_into`
are on the life's session, never in `player_canon`, so nothing a made-up
character did is read into the player's own stories.

**Nothing of a life's words reaches analytics or logs.** `life_outcome_rolled`
is a tier, a risk and a boolean; `stat_moved` a bar and a direction;
`beat_played` gains `life: true`. Logs carry ids and codes.

**A life's twist and its stage hooks never leave the server.** `lifeSheetView`
sends `twist.tease` (hand-written per ingredient, containing none of the
twist's `tells`: `spoilers.test.ts`) and the stages' numbers and ages. The
label, the text and every hook stay on the stored sheet for the writer. The
shown parts of a sheet (title, premise, the other dealt parts, the cast) are
checked for the twist's `tells` before a sheet is kept (`twistLeak`); that
catches a writer that states the twist, not one that paraphrases it, which is
the prompt's rule to hold.

**A sheet deals no orientation.** No one in the cast is a crush, the two
classmates are one of each gender for every character, and neither the draw
nor the prompt says who the character likes. That is set by the player's first
romantic choice (B2).

**A life's bars leave the server as cells.** `lifeBarsView` sends 0–10; the
0–100 numbers, ingredient ids, the seed and the opening balance are not in any
view. The balance is shown by tab alone, which reads a life's own account
while one is in progress (`tabAccount`).

**"Your life" never costs a story anything.** `player_life`,
`player_life_changes` and `life_story_lines` (the player's own mood and social
standing, and a line per finished story) are written only for players
`LIFE_SCREEN` and `LIFE_STATE` both cover. The scales move in the consequence
step's one call (`consequence.life.you`), after the story's own consequences
and standings have committed, in a transaction of their own, only by the
caller that won `claimConsequences`; a step is clamped to `MAX_STAT_STEP` and
applied to the value as drifted to now, and every change is logged with its
beat. A timeline line is written after the ending page, in the same call
(`ending.summarise.life`), and dropped if it names anyone in the story the
player never met. A failure anywhere is logged as `your_life_failed` (stage,
ids and codes only) and read or written as nothing: never a beat, a
consequence or an ending. With `LIFE_SCREEN=off` every prompt is exactly the
one before it existed and no response carries it. The 0–100 numbers never
reach a response or a prompt: the screen gets 10 cells and a fixed word, the
models get the word. Only ever the player's own rows (§3).

**The reader's canon never costs a story anything, and a set-up never
overwrites it.** `player_canon` and `player_canon_household` (what stories have
settled about "you": love life and partner, home and who they live with, school
or work) are for every player (the product owner's call, 2026-12-09: facts for
everyone, without the rest of the life layer). Written by every consequence
call, plain or life (`aboutReader`, in each schema; `CANON_RULES` in each system
prompt, the same for every reader), after the story's own consequences have
committed, in a transaction of their own under the player's canon lock
(`lockPlayerCanon`), only by the caller that won `claimConsequences`; a failure
is logged as `player_canon_failed` (stage, ids and codes only) and dropped.
The rules are in `canonAfter` (pure and tested):

- A fact a story's set-up (`source: story`) proposes is written only while it
  is unknown (or, for a partner the canon knew of but never named, the same
  relationship naming them); only a decision's change (`source: choice`)
  overwrites one.
- A decision that swaps the partner for someone else is believed only when the
  old partner is in that story's cast; otherwise its love-life part is dropped.
- The exception: a story made from what ChatGPT sent (`origin: chatgpt`, the
  player's real life) overwrites each fact (love life, home with who they
  live with, school or work) the first time it settles it, whatever its
  source.
- **Each fact remembers the story that set it** (`love_life_storyline_id`,
  `home_storyline_id`, `school_or_work_storyline_id`, and
  `player_canon_household.storyline_id`; null for the backfill and for facts
  from before 2026-12-10, set null if the story is deleted). **A story from
  the player's real life is told only facts a story from real life set**
  (`readerCanon(…, { forRealLife: true })`: its premise in the pool job, and
  every beat, consequence and ending through `assembleStorylineContext`),
  never the first story's, a pool story's or the backfill's, which are
  fiction about them. A story from real life never wipes what an earlier one
  set by leaving it out (the same home keeps its household, "together"
  without a partner keeps the partner), only what it says differently. A
  first story replaced for good at its break (`startAtBreak`) takes its facts
  with it (`forgetCanonFrom`), and those no story is recorded for only when
  it's the player's only story. Deleting a ChatGPT story (`deleteStory`)
  takes the facts it set. **Fails:** loudly, in `canon.integration.test.ts`
  and `first-story-replaced.integration.test.ts`.
- A decision restating the same home leaves the household; a full household
  keeps its newest; nobody lives with the reader in a romantic role but the
  partner.
  Partner and household are only ever the player's own non-self persons (§3),
  checked under the lock. The backfill (`backfill-player-canon`) writes as a
  set-up does, once per player (`backfilled_at`, set in the same transaction),
  one run per player at a time (a session advisory lock as a lease). Read
  (`readerCanon`, never throwing) for every live account, never a deleted one.
  Model-written facts only, never player text; never logged, never in
  analytics, never in a response, never read into another player's story: on a
  story for two, a beat that crosses never restates it (the duet rule in the
  consequence prompt). One row per player: a guest's canon moves into an
  account without one and gives way to an account's own
  (`makeRoomForGuestCanon`, under the same lock); a merge of duplicate people
  re-points it (`PERSON_REFERENCES`), taking the canon lock before it locks the
  people, the same order as a canon write.

**A plan never costs a story anything, and the calendar never disagrees with
it.** soon's plans (`plans`, `plan_people`) are the player's alone, like every
story row (§3): written only on their own playthroughs, read only for them,
never the other side of a story for two, and deleted with the story or the
account (every key cascades). An invite's answer is applied in the answer's own
transaction (`applyChoiceAct`, in a savepoint: a failing act is logged as
`choice_act_failed` and costs only the plan, never the answer), once, so a plan
exists exactly when the story says yes. A decision's plans are written after the story's consequences commit,
by the claim's winner, in their own transaction; a failure is logged as
`soon_plans_failed` (stage and code only) and dropped. Dates are always worked
out in code (`resolveWhen`), never taken from the model. Only people the player
had met are ever on a plan, and a plan naming anyone else in its story is never
shown. When the other player in a story for two deletes their
account, `forgetDuetPartner` renames them in that side's plans too. Nothing about a plan reaches analytics but its kind and counts
(`plan_added`, `calendar_invite_answered`). A reader without phone apps gets
every prompt and schema byte for byte as before (`unchanged.prompt.test.ts`).

**The player's time zone is never a reason to fail.** `X-Bramble-Timezone` is
kept on the account only when it is a valid IANA zone (`isTimeZone`) and
differs from the stored one; anything else is ignored, and a failure to store
it is logged and the request served.

**A cast judgment never costs a story anything.** Cast tiers
(`persons.cast_tier`) are judged after a story has ended and its ending is
written, by the cast sweep, or once for a current story by
`judge-current-casts`; never on a request a player waits on. The judgment
writes only `persons.cast_tier`/`cast_tier_at` and the session's `cast_*`
columns, never the ending, the timeline or a turn. A failure is logged as
`cast_judge_failed` (ids and codes only), counted against `CAST_MAX_ATTEMPTS`
and dropped. A tier is never lowered by a judgment; only the main cast's cap
(`MAIN_CAST_MAX`) moves someone down, to supporting.

**Who's in your life shows only what the player has lived.** `GET
/api/v1/people` (`your-people.service.ts`) lists only the player's own people
(`persons.user_id`), only those met in one of their playthroughs, and only words
that name nobody in any of their stories they haven't met. Cast tiers become
`yourPeople` and `aroundYou`; extras and the tier names never reach the client,
and neither do trust, tension, the 0–100 numbers or facts. A failure reading it
is logged as `life_screen_failed` (code only) and returns `life: null`.

**A recast never costs a player their next story.** Recasting the next story
with the player's own people (`story_recasts`, `src/lib/services/life/recast.service.ts`)
runs on the worker, never on a request. A read waits on it (`nextStatus:
preparing`) for at most `RECAST_WAIT_MS` (90 s) from when it was asked for;
after that, or when every attempt has failed, the switch is off or the breaker
is open, the plain story is offered. Once a read has shown the plain story (it
expired the recast), that recast is never used: the worker only writes `ready`
over its own `running` claim, and an expired row stays expired. A recast that
nobody read during the 90 s (the player wasn't looking) is still used when it's
ready: no card showed anything else. Starting a story never waits on one. A recast only ever gives a
role to the player's own persons, never `is_self` (`copyTemplate` re-reads them
under the player's id), and the recast story is only ever copied for that
player (§3). In a story for two, only roles unique to this player's side are
recast (every shared role and the other player's character are fixed), and a
beat naming a person this side was recast with never crosses to the other side:
one player's real people never reach the other's story. Logs carry ids, codes
and counts only.

**The storyteller never costs a player their next story, and never overrides
their own.** For players `STORYTELLER` covers, the next story is picked by
`pickNext` (`src/lib/life/storyteller.ts`, pure) from the same deck, after the
same exclusions, as before: their own story from ChatGPT or for two still comes
first, and the 90 s wait for one being written runs before anything is picked.
A thin deck always yields a story when one exists (weights only reorder;
nothing is dropped). `storyline_sessions.next_focus_person_id` and
`next_avoid_person_ids` only ever hold the player's own persons, read under
their id, and only steer that session's recast of that template (`steerFor`
checks `next_template_id` still matches). The teaser on `next` names only people
the player has met: the recast's line is checked against every role that stays
and every person of theirs left out (`cleanTeaser`), a story's own line names
nobody, and the hook is used only when it names nobody unmet. Logs carry ids
and reason codes only (`repair:<person id>`).

**No dashes in generated text (2026-12-09).** Em dashes read as an AI
giveaway, so every generated output is passed through `withoutDashes`
(`src/lib/ai/noDashes.ts`) where it is parsed, in both generators
(`generator.openai.ts`, `generator.fake.ts`), the finished value and every
streamed partial, before any writer reads it. Nothing downstream has to
remember it, and nothing should write generated text that bypasses a
`Generator`. Strings under ids, codes, names and time labels (`keepsDashes`)
are left as written; everything else (beats, surfaces, endings, teasers,
templates, standing and life lines) has em dashes, spaced en dashes and lone
double hyphens rewritten as commas or "…". It runs after the provider has
checked the schema, so an answer the cleaning would take past a limit (an
unspaced dash, "a—b" to "a, b") is cleaned compactly instead ("a,b"), which
never makes a field longer (`withoutDashesFitting`). Text saved before this
keeps its dashes, so anything compared with saved text compares both without
them (`withUnanswered`, `newFacts`, the canon's `sameHome`). The prompts carry `NO_DASHES_RULE` and no em dash of their own, which
`no-dashes.prompt.test.ts` holds; how it fails: silently, a dash on screen.

---

**A person's texting profile is only ever filled, or rewritten from itself.**
`persons.voiceProfile.texting` is how that person texts in every story, so a
later story's writer, a recast or the backfill may write one only where there
is none it can read (`fillTexting`, under a row lock: `readTexting` is null),
keeping the rest of the profile. One this build can't read counts as none here
as everywhere that reads it. The one replacement: a profile written to older
rules (`textingIsCurrent` false: no `version`, or one below `TEXTING_VERSION`)
is rewritten once by `voice.texting`, shown the old one so the person still
sounds like themselves, through the same moderation and backoff
(`ensureTextingVoices`, `fillTexting`'s `replaceOutdated`), and only by a
current one, never by another story's profile. The only other change is the
story-for-two rename when a player deletes their account
(`renameInStoryline`). Merging two of the same person keeps one, a current one
over an old one (`mergedVoiceProfile`). **Fails:** silently: Maya starts texting like someone
else halfway through her life, and nothing errors.

## 6. Conventions with no enforcement

- **A guest token is only as good as its row.** Guest tokens are long-lived
  (seven days) and signed by us; what ends one is `getLiveGuest` failing on the
  next request — deleted, claimed or expired. Anything that authenticates a
  guest token without that read would let a claimed or swept guest keep playing.
  `requireCurrentUser` and `requireGuestFromHeader` both do it.
- **A guest's limit is beats, not energy**, and `assertMayPlay` is the only
  place that decides which applies. Calling `assertEnergy` directly on a path a
  guest can reach would charge them energy they have no screen for and skip the
  beat limit.

- **`narrativeOrder` uses gaps of 1000** (1000, 2000, 3000…) so a mid-story
  insert can take 1500 without renumbering. Gaps of 10 were the original
  convention and were too tight: after 10/15/20, a second insert in that slot has
  only 12–14 left, and a handful of steered decisions in one region of a story
  exhaust the integers entirely.
  `(storylineId, narrativeOrder)` **is now unique**, so a collision fails loudly
  instead of leaving two beats to order arbitrarily. Allocate the value inside
  the write transaction — reading the timeline and then inserting outside one is
  a race that the unique index will now reject rather than silently absorb.
- **`storylineLinks` has no ordering CHECK**, deliberately — `sequel` is
  directional. The consequence is that `parallel` and `crossover`, where
  direction is meaningless, _can_ be stored twice reversed. Decide a convention
  if those get used.
- **`storylineSessions.playheadOrder` is how far a playthrough has got**, held
  as an `events.narrativeOrder`. `0` means "before everything", matching what
  `gapOrderAfter` already assumes for an empty timeline. It is **per-session**
  (two readers of one storyline stand in different places), **monotonic** (both
  writers only ever raise it, so a retry cannot walk it backwards), and running
  past the last beat is **not an error** — the step becomes a no-op and the
  reader simply sees everything, which by then is everything they have been
  through.
  The turn stage is shown only beats at or below it; the **arc and consequence
  stages are deliberately shown all of them** and narrowing either breaks
  something quiet (a summary describing only the opening; a relationship state
  with no legal beat to attach to).
- **`arcSummary` is deliberately absent from the turn prompt.** It is computed
  from the whole timeline, so rendering it would hand the model the ending
  however carefully the timeline itself is cut. It survives for the sweep and
  the UI.
- **`storyTurns.consequencesGeneratedAt` is what makes a turn resolved**, and it
  is stamped whatever the consequences came to — including nothing. Inferring it
  from "a beat points at this turn" conflates _never computed_ with _computed and
  legitimately empty_, and the consequence prompt is allowed to return empty, so
  the second is common: 38 of 65 answered turns were in it. Each one re-generated
  on every retry and could write a beat the second time that the first had not.
  Null means "still owed", which is the queryable resumable state the two-call
  answer/consequence split was built around. The claim is a guarded `UPDATE …
WHERE consequences_generated_at IS NULL` inside the write transaction, so two
  concurrent generations cannot both commit beats for one decision.
- **The reader's pronouns are never in a system prompt, and in a beat
  writer's prompt never before a cache break.** `renderReader` (`you.ts`) puts
  them, or that the reader's gender is not known, in the user section: in the
  beat writer just before `## Cast`, after every one of the timeline's breaks;
  in the consequence step inside its first stretch, which holds only what is
  fixed for the story. A system prompt is cached and shared by every reader of
  a writer, and a stretch before a break is reused only while it repeats word
  for word, so pronouns in either would split the cache by reader, silently,
  as a cost rather than an error. `you.prompt.test.ts` holds both.
- **The reader's canon ("## About the reader", `renderAboutReader`) is never
  in a system prompt, and never before a cache break.** It sits in the user
  section of every prompt that writes "you": in the beat writer just after
  `## The reader`; in the consequence step after the timeline (unlike the
  pronouns, a decision can change it, so it can't sit in the first stretch);
  in the ending, the recast and `personal.rewrite` beside the reader's
  pronouns. With nothing known it still renders (saying so, and the romance
  rule), so every reader gets the same section shape. `canon.prompt.test.ts`
  holds that system prompts and cache breaks are the same whatever it says.
- **`arcSummary` recompute dedup** is by comparing `arcSummaryGeneratedAt`
  against the newest event's `createdAt`. Nothing marks a session as already
  summarised, so a sweep that ignores this will recompute forever.

---

## 7. Drizzle traps specific to this repo

- **Drizzle 1.0 has two relational APIs and they are not interchangeable.**
  Passing `schema` to `drizzle()` populates `db._query.*` from the older
  `relations()` helper at `drizzle-orm/_relations`; passing `relations`
  populates `db.query.*` from `defineRelations`. This repo uses the second and
  keeps its whole graph in `src/db/relations.ts`. Table files define tables
  only. Adding a `relations()` block back to one does nothing — it is never
  read, because `schema` is not passed.
- **A broken relation typechecks.** Relations resolve when a query runs, so a
  wrong `alias`, a swapped `through()` column or a missing inverse passes
  `typecheck` and `lint` and then fails at runtime — or worse, silently returns
  empty arrays. `src/db/relations.integration.test.ts` is the only thing that
  catches this; it needs the seeded database and runs in CI's Database job.
- **`one` is nullable by default**, so every `notNull` foreign key needs
  `optional: false` in `relations.ts`. Nothing cross-checks this against the
  column definition — get it wrong and the type lies about nullability.
- **Every `pgTable` _and_ every `pgEnum` must be exported from
  `src/db/schema/tables/index.ts`** — that barrel is what `drizzle.config.ts`
  reads. An unexported enum is still used as a column type, producing SQL that
  fails with `type "…" does not exist`.
- `storyTurns.selectedChoiceId` needs its explicit `AnyPgColumn` return type.
  Without it the mutual reference with `turnChoices` makes TypeScript fall back
  to `any` (TS7022).

---

## Where enforcement should live

Prefer, in order:

1. **The database**, when a CHECK or unique index can express it — as with pair
   ordering and one-self-per-user.
2. **A service function** that owns the write, so callers can't assemble an
   invalid row — the practical answer for everything in §3.
3. **This document**, for rules that are genuinely product-level (§1) or
   conventions (§6).

When something in §3 or §4 actually goes wrong in practice, that is the signal
to promote it from here into a constraint.
