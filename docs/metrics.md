# Metrics

Two sources, and the split is deliberate.

**PostHog** answers behavioural questions — funnels, retention, how often a thing
happens relative to another thing. Server events are sent from here as well as
from the Mac, because server events are _complete_: an ad blocker or a corporate
firewall can stop the client's, and nothing can stop these. Both ends identify
the person as `users.id` lowercased, so one human is one PostHog person.

**Admins are left out.** An account whose Clerk public metadata is
`{ "role": "admin" }` (`users.role = 'admin'`) produces no server events, the
same rule and the same check as the usage-data opt-out (`sendsUsageEvents` in
`src/lib/services/users/users.reader.ts`), and `GET /api/me`'s `isAdmin` tells
the iPhone to send none either. The team playing its own game would otherwise
blur every funnel. Events sent before someone was made an admin stay in PostHog.

**SQL against our own tables** answers anything about money or limits. Those
questions need to be exact, and PostHog is a sampled, best-effort pipeline we do
not own. Everything below runs against the database, needs no new tables, and is
true even for readers who have opted out of analytics — because none of it is
analytics, it is accounting. These queries count admins too; to leave the team
out, join `users u on u.id = s.user_id` and add `and u.role <> 'admin'`.

Run with `doppler run -- psql "$DATABASE_URL"`.

## Beats generated per day

What the model is actually being asked to do. One row per turn written, so this
is the volume the energy allowance caps.

```sql
select date_trunc('day', t.created_at) as day,
       count(*)                        as beats,
       count(distinct s.user_id)       as readers,
       round(count(*)::numeric / nullif(count(distinct s.user_id), 0), 1) as beats_per_reader
from story_turns t
join storyline_sessions s on s.id = t.session_id
where t.created_at >= now() - interval '30 days'
group by 1
order by 1 desc;
```

`beats_per_reader` against the daily cap is the number that says whether the cap
is doing anything. If it sits far below 20, the limit is not the thing shaping
behaviour and tightening it would only annoy people.

Each beat written is also the PostHog event `beat_played`, with `turn_order`,
`surfaces` (types only), `beyond_script`, `started_from_event`, `generation_ms`
(the model writing the beat), `wait_ms` (from the request reaching the server to
the beat being written, so the writing plus anything settled first),
`first_part_ms` (streamed beats only: until the headline or first text was sent)
and `origin`: where the story came from, `seed`, `reborn`, `reddit` or
`chatgpt` for a pool story, `none` for one never in the pool (a guest's opening,
a Mac import). Never which story. Breaking retention or beats per player down by
`origin` is what tells ChatGPT stories from pool ones. A resumed turn is not a
beat and fires nothing.

### How much stories use surfaces

`beat_played` also carries `surface`: what the beat arrived on,
`imessage_notifications`, `email`, `boarding_pass`, or `none` for a plain beat
(including one whose surface failed its checks and played as text). The type
only, never a word of it. It is recorded for everyone, whatever `MORE_SURFACES`
says, so the share of beats that arrive through the phone or the desk can be
compared before and after the switch. `more_surfaces` says whether an email and
a boarding pass were on offer for that beat (`MORE_SURFACES` covers the player,
an iPhone asked, and it isn't the first story). `surface` is `dm_messages` for a
beat of DMs, `bank_transaction` for money in tab and `calendar_invite` for one
of soon's invites, and `phone_apps` says whether the phone's apps were on offer
(`PHONE_APPS` covers the player, their app is iOS build 60 or later, an
account, and it isn't the first story).
`surface_written` is the kind the writer chose for the beat, before any check:
it differs from `surface` only when what it wrote failed its checks and the beat
played as `none` (since 2026-12-07).

- **Share of beats with a surface:** `beat_played` where `surface != 'none'`
  over all `beat_played`, by week. Before `MORE_SURFACES`, nearly all of them
  were `none`.
- **The switch's effect:** the same, split by `more_surfaces`, on stories that
  aren't the first (the first story never has it on). Also `surface` broken down
  within `more_surfaces = true`, to see whether emails and passes are used or
  everything is still texts.
- **Phone apps used:** `surface` in (`dm_messages`, `bank_transaction`,
  `calendar_invite`) over beats with `phone_apps = true` and `surface != 'none'`.
  The writer aims for about one in five beats on the phone. `surface_written`
  in those kinds with `surface = 'none'` counts app beats lost to their checks.
- **Whether it keeps players:** beats per player per week and day-7 return for
  players whose beats are mostly `more_surfaces = true` against the rest. With
  the switch at `admins` this is only the team; read it once it is `on`.

### tab, the phone's bank

Two server events, both kinds and counts only: **never an amount, a note, a
merchant or a name** (the balance is the player's alone; see `/privacy`).

- **`tab_transaction_written`**, once per beat written with money in tab:
  `kind` (`received`, `sent`, `request`, `purchase`), `fitted` (whether the
  balance made something on the beat smaller or left it out: how often players
  run low), and `acts` (how many of its choices act in tab: 2 on a request
  written as asked, a pay and a decline).
- **`tab_request_answered`**, once per request, on the answer that answered its
  beat (a retried answer is never counted again): `outcome` is `paid` (the
  choice that pays it), `declined` (the one that declines it) or `other`
  (another choice, which leaves it declined).

Reading them:

- **How much stories use tab:** `beat_played` where `surface =
'bank_transaction'` over `beat_played` where `phone_apps`, by week; and
  `tab_transaction_written` broken down by `kind`.
- **Whether requests are a real choice:** `tab_request_answered` by `outcome`.
  Nearly all `paid` (or `declined`) means the choice isn't one; a lot of
  `other` means requests land on beats where something else matters more.
- **Whether balances run out:** the share of `tab_transaction_written` with
  `fitted = true`. Near zero is expected at about $240 and amounts under $100.

## Stories finished, and how long they ran

Every story ends somewhere around 16–24 beats (`storylines.target_beats`, 20 by
default). The PostHog event is `story_ended` with `turns` (how many beats
it took), `origin` (as below) and `phase`: `closing` when the model chose the moment, `must_end` when
the cap forced it, `early` when it ended before its closing window because someone in it had
blocked the reader (since 2026-12-11; `turns` is then under 16). A high share of `must_end` means the model is not finding
endings on its own and the closing instructions need work. **The first story
is the exception**: it ends exactly on its `target_beats` by design
(`storylines.opening_id` is set), so its `story_ended` is `phase: must_end` with
`turns` equal to that target (later only for a first story already past 10 when
endings shipped) and says nothing about the model (a first season, build 55 on, ends in its
episode 4 like any season: `first_season: true`). Leave it out when judging the closing instructions
(`where l.opening_id is null` below, joining `storylines l on l.id =
s.storyline_id`). From the database:

```sql
select date_trunc('day', s.ended_at)  as day,
       count(*)                       as stories_ended,
       round(avg(t.turn_order), 1)    as avg_beats
from storyline_sessions s
join story_turns t on t.session_id = s.id and t.is_ending
where s.ended_at >= now() - interval '30 days'
group by 1
order by 1 desc;
```

## Episodes

A pool or ChatGPT story started while `EPISODES` covers the player is told in
four episodes of about five beats, with a break between them
(`storyline_sessions.episodic`; `next_story_started` carries `episodic`). The
server sends `episode_ended` when an episode's last beat is written (`episode`
1–4, `of` 4, `beats` it took, `origin`; the fourth comes with `story_ended`) and
`episode_started` when the first beat of episode 2, 3 or 4 is written, with `how`:
`countdown` (the break's 8 s countdown ran out), `tap` ("next episode", and
anything that didn't say), or `morning_text` (since 2026-12-08: a morning text
the reply sweep wrote at the break opened it, with no tap; leave these out when
reading how players go on from a break); never again for a beat that takes a
set-aside beat's place (that beat started the episode, and was recorded then).
`beat_played` carries `episode` in an episodic story.
The app sends `episode_next_started` and `episode_countdown_paused` itself.

**The first story as a season** (iPhone build 55 and later, 2026-12-07): the
first story is episode 1 of the player's life, five beats, then a break.
`episode_ended`, `episode_started` and `story_ended` carry `first_season: true`
for it (absent on every other story), and `beat_played` still carries
`first_story_beats` (5). **Any "finished the first story" query must split on
`first_season`**: a short first story ends at beat 5 (`story_ended` with
`first_story_beats` 5), a first season only at the end of episode 4, so counting
`story_ended` with `first_story_beats` alone mixes the two and drops sharply as
build 55 takes over. For a first season, its beat 5 is `episode_ended` with
`first_season = true` and `episode = 1`.

- **"Episode 2 started" for new players:** `episode_started` where
  `first_season = true` and `episode = 2`, against `episode_ended` where
  `first_season = true` and `episode = 1`: the share who go on past the first
  break. It replaces "reached a second story" as the first story's measure
  (until build 55, 29% of new players left at the first story's ending).
  ```sql
  select count(distinct person_id) filter (where event = 'episode_started') /
         nullif(count(distinct person_id) filter (where event = 'episode_ended'), 0)
  from events
  where event in ('episode_started', 'episode_ended')
    and properties.first_season = true
    and ((event = 'episode_ended' and properties.episode = 1)
      or (event = 'episode_started' and properties.episode = 2))
    and timestamp > now() - interval 14 day
  ```
- **Going on from a break:** `episode_started` against `episode_ended` with
  `episode` 1–3, by `episode`. The share with `how = countdown` is the autoplay
  rate.
- **Finishing episodic stories against the rest:** `story_ended` among stories
  whose `next_story_started` had `episodic` true, against false, over the same
  weeks (both arms only while `EPISODES` is `admins` or a test).

Where players stop, from the database:

```sql
select t.episode, count(*) filter (where t.ends_episode) as episodes_ended,
       count(*) filter (where t.is_ending) as stories_ended
from story_turns t
join storyline_sessions s on s.id = t.session_id and s.episodic
where t.created_at >= now() - interval '30 days'
group by 1
order by 1;
```

## The season swap

The player's own ChatGPT story offered at an episode break of a pool story or
their first story (next.service.ts). Ids and codes only.

- `season_shelved` (`episode` it was shelved after, `origin` `seed`/`reborn`/`reddit`,
  `reply_pending`): a pool story put on the shelf for it.
- `season_replaced` (`episode`): a first story replaced for good.
- `season_resumed` (`episodes_done`, `days_shelved` bucket `0`, `1`, `2-6`,
  `7-13`, `14-30`): a shelved story taken up again after a later one ended.
- `next_story_started` carries `from` (`ending` or `episode_break`) and
  `resumed` (a shelved story taken up again).

- **Take-up at the break:** `next_story_started` with `from = episode_break`
  against reads of a break offering it (not counted server-side; the app's own
  events).
- **Coming back:** `season_resumed` against `season_shelved`, by week.

## The story pool

How answers become pool stories. Every row is one answer's story; the outcome
says what happened to it. A high share of `declined` or `low_quality` is the
writer doing its job (quality over quantity), not a fault. A player's own
`chatgpt` story is never `low_quality`, `spoils_opening` or `harms_real_person`
after 2026-12-10 (its check gives only safety reasons and `quotes_answer`; its
score is still recorded), and the worker's `template_finished` line no longer
carries `rewritten`: nothing is written a second time.

```sql
select origin, status, reason, count(*), round(avg(quality_score), 1) as avg_score
from story_templates
group by 1, 2, 3
order by 1, 2, 4 desc;
```

The PostHog event `next_story_started` carries `origin` (`seed`, `reborn`) and
`how` (`countdown`, `begin_now`, or `later` from the notebook). The share of
`story_ended` followed by a `next_story_started` is how often players go on; the
share with `how = countdown` is the autoplay rate. The app sends
`next_story_stayed` and `countdown_paused` itself. It also carries `recast` (a boolean: the story was recast with the player's own people), never who.
For players the storyteller covers (`STORYTELLER`), it also carries `storyteller`,
why the story was picked: `chatgpt` or `duet` (their own, first as always),
`repair` (a story for someone in their main cast who is hurt; never
who), `drift` (someone in their main cast they haven't seen in a while reaches
out, at most once in three picks; never who), `reconnect` (someone in their main cast reaches out while the player's
social standing is low, for players "your life" covers too; never who),
`relief` (lighter after a heavy story, or while the player's mood is low),
`twist` (after a light one), `fit`
(the best fit for their cast) or `deck` (the usual order). Absent for everyone
else, so `storyteller is set` splits the two groups when comparing how often
players go on.

## Bramble in ChatGPT

`chatgpt_connected` (once per account, the first signed-in call to `/api/mcp`)
and `chatgpt_story_requested`, once per request, with `outcome` (`queued`,
`limited` past eight a day, `flagged` by moderation and not kept, `not_written`
when a link had nothing to make a story from), `via` (`mcp` for
`write_my_story`, `link` for a link ChatGPT wrote, sent by the iPhone app) and
`stories` (how many were queued: at most 1 from `mcp`, up to 8 from a link).
A link's `not_written` also carries `situations_returned`, how many situations
the model found before they were fitted to a story's limits (`fit.ts`), so
"nothing there" can be told from "nothing fitted"; `note_size` (`short` under
200 characters, `medium` to 1000, `long`) and `paragraphs`, so a one-line note
can be told from a full one; and `skipped`, the codes the model gave for each
situation it left out (`health`, `mental_health`, `money_or_legal`,
`identifying`, `logistics`, `sexual`, `religion_or_sexuality`, `too_thin`,
`repeat`, `other`), so a strict filter can be told from thin notes. A link
whose story is the model's fallback (nothing else kept: the strongest thin
situation) carries `fallback`: `named`, or `unnamed` when someone in it is kept
only by who they are to the player ("a guy from class"; since 2026-12-07, and
only when every situation left out was `too_thin`). Never what was sent. Each
link also logs `{"event":"chatgpt_situations","returned":n,"kept":k,"fallback":"named"|"unnamed","fitted":{…}}`:
counts, `fallback` when it was used, and which limits were trimmed (`people`,
`relationship`, `details`, …, and `unnamed` for each person kept by role),
never the text. Before 2026-12-07 `fallback` was `true`/`false` and never
appeared: the fallback needed a named person, and the thin notes had none. Before 2026-11-26 a situation over any limit was dropped whole,
and a link the app left mid-request was lost; the fix trims instead and lets
the request finish. The same link from the same account within 30 minutes is
answered from Redis (`link-once.ts`: a SHA-256 of the account and note, and the
answer), so a repeat records no second `chatgpt_story_requested`. A story from ChatGPT that's started shows as
`next_story_started` with `origin: chatgpt`.

## Stories for two

`invite_created` (a player made an invite), `invite_accepted` (someone accepted
one: both sides are written) and `duet_started` with `side` (`a` the inviter's,
`b` the invitee's) when a player starts their side. No codes, names or ids
beyond the player's own. A side's beats are `beat_played` with `origin: duet`.
Acceptance rate: `invite_accepted` / `invite_created`. Both playing:
duets with `duet_started` for both sides.

**The inviter's funnel** (since 2026-11-28), all on the inviter's own person, so
no id joins the two players: `invite_created` → `invite_was_accepted` (their
friend accepted) → `duet_partner_started` with `side` (their friend started
their side; it's recorded for each player when the other starts). `push_sent`
with `kind: invite_accepted` is "your friend said yes." to the inviter, and
`notification_opened` with the same kind its tap.

The app's own invite events (iOS): `invite_shared` with `outcome` (`shared`,
`cancelled`, `limit`, `failed`), `invite_code_entered` with `from` (`link`,
`typed`, `settings`, `people`, `paused`), `invite_accept_answered` with
`outcome` (`accepted`, `used`, `own`, `expired`, `unknown`, `failed`; named
`invite_accepted` in builds before 2026-11-28, which also counted failures, so
count acceptances from the server's `invite_accepted`) and `invite_declined`.
The invite page sends no analytics; it logs `invite_page_viewed` with its state
(`open`, `accepted`, `expired`, `missing`), never the code. The premise stock is in the logs, not
analytics: `duet-premise-sweep` logs `stock`, `written`, `rejected` and `failed`
each run, and a high `rejected` means the writer prompt needs work.

Crossings (what one side does that the other's character would know):
`duet_crossed` on the receiving player, with `from_side`, `held` (their side
hadn't started), `count` and `outcome`: `queued` when the consequence step
queues one, `quoted` for beats kept back because they repeated a reply the
reader typed (5 or more words in a row; typed words never cross); and
`duet_crossing_delivered` when it opens their beat. Delivered / crossed
(`outcome: queued`) is how often one actually lands. `push_sent` with `kind: duet_moved` is "your story for
two just moved", sent at most once per latest turn to a player away 30 minutes
with a crossing waiting.

## Story reports

Players reporting a story (`POST .../report`). Each report also raises its own
Sentry warning (tag `flow:story_report`), which is the alert; the PostHog event
`story_reported` carries `reason` and `origin` (`seed`, `reborn`, or `none` for
a story not from the pool). The review queue is the table, read with
`review-reports list` (`docs/deployment.md`):

```sql
select status, reason, count(*) from story_reports group by 1, 2 order by 1, 3 desc;
```

## Readers who hit zero energy, per day

Who the limit is actually biting. A reader is counted on a day if a turn they
played that day left their battery below one whole point, so the next would be
refused until a point came back. The same rule as `energy.service.ts`
(`batteryAt`): 20 points, one back every hour, capped at 20, free beats spending
nothing. Run as a recursive walk over each reader's turns, starting them full at
their first turn in the last 32 days; the two extra days make that exact for
anyone who was full at any point in them, as the service's lookback does.

```sql
with recursive spends as (
  select s.user_id,
         t.created_at,
         row_number() over (partition by s.user_id order by t.created_at) as n
  from story_turns t
  join storyline_sessions s on s.id = t.session_id
  where t.free = false
    and t.created_at >= now() - interval '32 days'
),
bucket as (
  -- Points left just after each turn: full before the first, less one.
  select user_id, n, created_at, 19::numeric as points
  from spends
  where n = 1
  union all
  select s.user_id,
         s.n,
         s.created_at,
         least(20, b.points + extract(epoch from s.created_at - b.created_at) / 3600) - 1
  from bucket b
  join spends s on s.user_id = b.user_id and s.n = b.n + 1
)
select date_trunc('day', created_at) as day,
       count(distinct user_id)       as readers_at_the_cap
from bucket
where points < 1                 -- ran out
  and created_at >= now() - interval '30 days'
group by 1
order by 1 desc;
```

The literals `20` and `19` (the limit, and the limit less one) and `3600` (an
hour, `POINT_MS`) duplicate code. Change them with `ENERGY_LIMIT` and
`POINT_MS` or this quietly measures the wrong thing. Until 2026-12-09 the rule
was a sliding 24 hours, so days before then counted under this rule show who
would have run out, not who did.

An ad hoc query: the recursive walk visits every turn of every reader one by
one, so it gets slow as play grows. Narrow the 32 days, or count the refusals
instead (the `energy_depleted` event in PostHog), before reaching for it on a
large table.

`energy_depleted`'s `retry_after_s` changed meaning on 2026-12-09 with the
same release: under the sliding window it was the wait for the oldest spent
point, up to about 86,400 s; now it's the wait for the next hourly point, up to
about 3,600 s (longer only after a concurrent overshoot). Don't compare it
across the release.

## Import success rate and median duration

```sql
select date_trunc('day', created_at) as day,
       count(*) filter (where status = 'ready')  as ready,
       count(*) filter (where status = 'failed') as failed,
       round(
         100.0 * count(*) filter (where status = 'ready')
         / nullif(count(*) filter (where status in ('ready', 'failed')), 0),
         1
       ) as success_rate_pct,
       percentile_cont(0.5) within group (
         order by extract(epoch from (updated_at - created_at))
       ) filter (where status = 'ready') as median_seconds
from imports
where created_at >= now() - interval '30 days'
group by 1
order by 1 desc;
```

Two caveats worth knowing before quoting the median. `updated_at` moves on every
stage change, so for a `ready` import it is the moment it finished — but for a
row that failed and was re-sent it is the _latest_ attempt, not the first. And
the duration is queue time plus run time, which is what a reader waits through
and therefore the honest number, but it is not a measure of how long extraction
takes.

### Why imports fail

```sql
select failure_code, count(*) as n
from imports
where status = 'failed' and created_at >= now() - interval '30 days'
group by 1
order by n desc;
```

`TRANSCRIPT_EXPIRED` dominating means jobs are not being picked up in time rather
than extraction being bad at its job — a queue problem wearing a generation
problem's clothes.

## Guest onboarding (PostHog)

The iPhone's first-run funnel, from the server's side. A guest is identified by
their `users.id` from the first request, so no event needs re-attributing when
they sign up as a new account; a guest who joins an **existing** account is
aliased into it (`trackAlias`), so their beats follow them.

| Event               | Properties                                                                                                                                 | Fired when                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `onboarding_opened` | `opening_id`                                                                                                                               | `GET /api/v1/onboarding/opening` is served              |
| `person_named`      | `relationship`, `pronouns_given` (`yes`/`no`), `premise` (`wedding`, `moving_away`, `just_broke_up`, `saw_you_tonight`, `found_the_photo`) | the guest's story is written                            |
| `guest_beat_played` | `n` (1–3)                                                                                                                                  | beat 1 is written (scripted), and beats 2 and 3 (model) |
| `signup_completed`  | `merged`, `method` when the app sent one                                                                                                   | `POST /api/v1/guests/claim` succeeds                    |

`save_shown` and `save_not_now` are sent by the app, which is the only place
they happen. Live guests right now, from the database:

```sql
select count(*) from users where is_guest and guest_expires_at > now();
```

**The first-story length test** (2026-11-25 → 2026-11-27, ended): each new
guest story was written to end on beat 5 or beat 10, half and half. Since
2026-11-27 every first story is 5 beats (`FIRST_STORY_BEATS` in
`story-phase.ts`, kept as the storyline's `target_beats`): of about 410 players
per arm, 74% finished the 5-beat story against 52% for 10, and 61% started a
second story against 46%. Sign-ups were the same. First stories' `beat_played`
and `story_ended` events still carry `first_story_beats` (5, or 10 for a story
written during the test); a person's arm was the value on their first
`beat_played`. From build 55 a first story is a season (`first_season: true` on
its `story_ended`, at the end of episode 4, not beat 5): split on it before
comparing finishing rates with these.

**The "story waiting" wording test** (2026-11-25 to 2026-12-08, over): each
player was in one arm for good (a hash of their id). `today` kept "your story's
waiting. / pick up where you left off."; `texts` said "2 new texts in your
story. / they're waiting on your answer." when the beat waiting for an answer
had texts, and "your story's waiting on your choice." when it had none.
`today` won (4.7% of sends opened and played within an hour, against 3.2%), so
since 2026-12-08 everyone gets it. `push_sent` still carries `copy`: `today`,
or `episode` for a player at the break between two episodes ("your next
episode's waiting. / pick up where you left off.", from 2026-12-05). `texts`
and `choice` appear only before 2026-12-08.

**Notifications at the play window** (2026-12-08, everyone, no switch;
push.policy.ts). Before it, pushes sent within 2 hours of a player's usual hour
were opened 22.9% of the time, against 15.5% when 6 or more hours off, and 42%
went 6 or more hours off. Since then each player's notifications wait for their
play window (the three hours in a row with the most of their answers over two
weeks, once there are 10), never 00:00–08:00 local. Every `push_sent` carries
`window_known` (whether a window was known when it went) and
`hours_from_window` (the hours between the local hour it went and where the
window opens, after the floor's mapping: 23:00 for a window starting
00:00–03:59, 08:00 for 04:00–07:59; the short way round, 0–12; null without
one). Read it as the share of
`push_sent` opened (`notification_opened` with the same `kind`, within a day)
by `hours_from_window` bucket and by `kind`, before and after 2026-12-08, and
the share sent 6+ hours off (it should fall to about none for `story_waiting`,
`battery_back` and `reply_arrived`; `duet_moved`, `invite_accepted` and
`story_ready` still go when they happen). A `reply_arrived` held for the window
and dropped because the player came back first sends nothing: the reply
sweep's log counts `held`, `heldSent` and `heldSkipped`. No names or story text.

**Who can be reached** (iOS, 2026-12-10). The app sets the person property
`notification_permission` on the account: `allowed`, `provisional` (quiet:
Notification Center only, asked for without a prompt as soon as there's an
account), `quiet_kept` (the player tapped Keep on a quiet notification: iOS
then reports authorized, but with alerts and the lock screen off it still
delivers to Notification Center only, and its prompt can't come back; only iOS
Settings turns banners on), `denied`, `not_determined` (or `ephemeral`, never
expected). It's set on the first read each launch and whenever it changes, once
per value per account; only on an identified account, never a guest or anyone
anonymous, and not with usage data off or for an admin. Reachable = `allowed`,
`provisional` or `quiet_kept` (the last two quietly); read `push_sent` opens by
its value to see what quiet delivery is worth. The desk's ask
(`notification_ask_shown` / `notification_ask_answered`) gained `from:
reply_sent`, the phone put down after a text or DM reply, beside
`episode_break`, `waiting_reply` and `ending`; it and the ChatGPT buttons still
show iOS's full prompt to a `provisional` player, so `provisional` moving to
`allowed` is mostly their conversion: a player can also turn banners on in iOS
Settings, and Keep moves `provisional` to `quiet_kept`, not `allowed`.

**The pauses test** (the story texts you; `pauses.ts`): with
`PAUSES_ROLLOUT=test`, half of players (by a hash of their id, its own salt) get
stories that pause for a reply in real time, and every admin does. Their
`beat_played` carries `pauses_arm` (`pauses` or `none`) while the test runs
(not with `PAUSES_ROLLOUT=on`, everyone, which ends the test),
and `pauses_rule: required` since 2026-11-29, when the server began choosing
the beat that pauses (once a day for a player who qualifies). Before that the
model only proposed pauses and almost never did (3–7 a day across about 100
qualifying players in the pauses half), so **read the test only from beats with
`pauses_rule`, from 2026-11-29**. A
pause records `reply_paused` (`delay`: `soon`, `tonight`, `tomorrow`) when the
beat is answered, and `reply_arrived` (`delay`, `late_ms`: how long after it was
due) when the sweep writes the reply; `push_sent` with `kind: reply_arrived`
when it was announced. Read it after about two weeks: day-7 returns (a
`beat_played` 7 days after the first) and beats per player per week, split by
`pauses_arm` on each player's first `beat_played`, plus `notification_opened`
with `kind: reply_arrived` against its `push_sent`.

**The story goes on around the wait** (2026-12-07, `PAUSE_STORY_GOES_ON`, on by
default; before it, 67% of paused players made 3+ desk taps within 2 minutes).
While a reply is pending the reader keeps playing: each beat written then
carries `reply_pending: true` on `beat_played`. When the reply itself is
written (by the sweep, or by the reader's request once it's due, or brought
forward at the story's last beat), `reply_landed` records `delay` (`soon`,
`tonight`, `tomorrow`), `beats_during_wait` (beats written between the pause and
the reply) and `set_aside` (`true` when the sweep set an unanswered beat aside
for it, the reader having been away from it 10 minutes; a reader still with it
gets the reply after their next answer, with no notification). The sweep logs
`setAside` and `waiting` counts too. `reply_arrived` stays on the sweep's replies only, so
`reply_landed` without `reply_arrived` is a reply the reader's own request
wrote. Compare desk taps within 2 minutes of `reply_paused`, and beats per
paused player per day, before and after the switch. No names or story text.

**The morning text** (2026-12-08, `morning-text.ts`; everyone, no switch): a
signed-up player in their first 7 days (from their first beat on any story)
who leaves their current story (latest beat answered, an episode break
included, or, since 2026-12-08's fix, a beat left open and unanswered, how most
players leave as the app writes the next beat at once; no reply already owed)
for 45 minutes is set a text for the next day where their play window opens
(see above; their usual hour, 10:00–20:00 local, without one), at most once a
local day. `morning_text_set` records `source` (`reply`:
the person they last texted back answers; `follow_up`: the person whose texts
they left open texts again; `first_text`: someone in their cast texts first),
`day` (whole days since their first beat, 0–6) and `open_beat` (`true` when
they left a beat open; never a story's first beat, nor a beat the sweep wrote,
whatever became of its notification). An open beat is set aside for the text when it's written, as
for a pause's reply (the player away from it 10 minutes, read again when the
text is saved), and `reply_landed` carries `set_aside` as for pauses. A player
with it then came back on their own, and it's dropped, as when they answer it
or read the story (`GET /world`, `GET /sessions/{id}`) before it's due; a
dropped one sends no event and doesn't count toward the day's one. The reply
sweep logs `morningSetAside`, `morningPresent` and `morningSetAsideLost`
counts. A `follow_up` in DMs is announced as "you've got a new message in your
story." The reply sweep writes it when due, free (no
battery spent, never held for none), and records `reply_arrived` with
`delay: tomorrow` and `source: morning`, then `push_sent` with `kind:
reply_arrived` when it was announced ("you've got a reply in your story." or
"you've got a new text in your story.", "they're waiting on your answer.";
never a name). `reply_landed` carries `source: morning` too. A player who asks
for a beat, reads the story, or answers its open beat before it's due came
back on their own: it's dropped, with no event. A player out of battery when it's set or due gets it no sooner than their next
point back (the app shows a charging desk at 0%, with nothing to open). At most
one lands per local day; one dropped before it lands doesn't count. The
notification says "a reply" or "a new text" only when the beat written really
opens with the intended sender's message (otherwise the usual reply wording:
"2 new texts in your story." or "your story's waiting on your choice."), and
`reply_landed` with `source: morning` is recorded only then. Read it against next-day returns of new players (about 8% before):
of the players with a `morning_text_set`, how many have a
`notification_opened` with `kind: reply_arrived` after its `push_sent`, and a
`beat_played` the day after the set; split by `source`, `day` and `open_beat`. A pause's
`reply_arrived` and `reply_landed` have no `source`. No names or story text.

## Model calls, per stage (logs)

Every successful model call logs one line, `{"event":"generation", ...}`, with
`prompt`, `stage`, `model`, `effort`, `tier` (`flex` or `default`, below),
`durationMs`, `inputTokens`,
`cachedInputTokens` (read from OpenAI's prompt cache, billed at a tenth),
`cacheWriteTokens` (written to it, billed at 1.25x), `outputTokens`,
`reasoningTokens` and `finishReason`. Numbers and names only, never the prompt or
the output. It is what tells the wait and the cost apart per stage: how long
consequences take against the beat, how much of a beat is thinking, and whether
the prompt cache is being hit. A settle after the response that fails logs
`consequences_later_failed` with the turn id.

**Flex.** The stages nobody waits on (consequences and endings, story summaries,
pool and ChatGPT stories) ask OpenAI's flex tier first, at Batch prices, and the
normal tier once if flex refuses or takes longer than the stage allows
(`StageModel.flex` in `src/lib/ai/models.ts`: 20 s for consequences). A refused
or slow flex call logs `generation_failed` with `tier: "flex"`, then the normal
call's line follows. Flex isn't offered on GPT-6.2 or later, so it goes when the
model changes.

**Short ids.** The beat and consequence prompts show each character and
relationship by the first six hex digits of its id (`short-ids.ts`), and the
server reads them back before saving, so the model never spends twenty tokens
writing a uuid.

**Why the cache stops where it does.** On gpt-6-astra (as on every model from
GPT-5.6) a request is read from the cache only up to a boundary: the end of the
system message or a block marked as a breakpoint, not any matching prefix. The
turn and consequence prompts mark theirs (`src/lib/ai/prompts/cache.ts`): after
the system message, after the consequence prompt's cast and relationships, and
inside the timeline at steps of four beats, behind the beats that still change
(the newest five, which carry "At stake", and on the consequence prompt anything
after the playhead). Everything after the last mark is new each beat and billed
at the plain rate. Their lines also carry `shape`, so consecutive beats of one
session can be compared:

```json
"shape": {
  "key": "3f9a01c2",
  "system": "a1b2c3d4:5321",
  "blocks": ["0c1d2e3f:812", "9a8b7c6d:20431", "11223344:4120", "55667788:9033"],
  "sections": ["head:…:120", "Recurring:…:300", "What has happened:…:24551", "Cast:…:2210"]
}
```

Each entry is `<first 8 hex of the SHA-256>:<characters>`, never the text. `key`
is the cache key (`turn:<session>` or `consequence:<session>`) hashed the same
way, to group one session's calls without its id. `blocks` are the stretches the
prompt is sent as, each but the last ending on a breakpoint; `sections` are its
`## ` sections in order (`head` is the part before the first, with the title).
Between two beats with the same `key`, the cached part should cover the blocks
whose hashes repeat; the first section whose hash changes is what broke the
prefix.

## Your life (logs)

"Your life" (the player's own mood and social standing, and a line per
finished story) sends no PostHog event: nothing about a player's character is
analytics. Its model calls are the usual `generation` lines under their own
prompt names, so their share and cost read straight off them:
`consequence.life.you` and `consequence.duet.life.you` (the life prompt with
the player's own steps), `ending.summarise.life` (the ending page with its
line) and `life.backfill` (one per player, once). A failure anywhere logs
`your_life_failed` with `stage` (`turn`, `consequence`, `ending`, `read`,
`storyteller`, `backfill`), ids and the error's code; nothing else is lost. The
backfill prints one `backfill_life` line of counts (`owed`, `queued`,
`written`, `skipped`, `failed`, `lines`, `stats`).

## The reader's canon (logs)

The reader's canon (what stories have settled about "you": love life, home,
school or work) sends no PostHog event: nothing about a player's character is
analytics, and no fact's text is ever logged. It rides in every consequence
prompt's one call (`consequence.*`, plain and life), so it has no `generation`
line of its own; the backfill's calls are `canon.backfill` (one per player,
once). A failure logs `player_canon_failed` with `stage` (`read`,
`consequence`, `backfill`), ids and the error's code; nothing else is lost.
The backfill prints one `backfill_player_canon` line of counts (`owed`,
`queued`, `written`, `skipped`, `failed`).

## soon, the calendar (PostHog)

Two server events, kinds and counts only: never a plan's title, place, date or
anyone's name.

- **`plan_added`**: a plan was stored. `source` (`consequence`: a decision made
  it; `invite`: an invite was answered), `status` (`planned`, `accepted`,
  `declined`), `has_time`, `approximate` (dated in UTC because the player's time
  zone wasn't known yet) and `people` (how many it's with).
- **`calendar_invite_answered`**: a beat's invite was answered through a
  choice's act. `outcome`: `accepted` or `declined`.

Questions it answers:

- **How often stories make plans:** `plan_added` by `source` per week, against
  `beat_played` with `phone_apps = true`.
- **Whether invites land:** `calendar_invite_answered` by `outcome`, against
  `beat_played` with `surface = 'calendar_invite'` (an invite answered with a
  choice that has no act, like "who's going?", counts in neither outcome).
- **Whether the time zone arrives:** the share of `plan_added` with
  `approximate = true`. It should fall to nearly nothing once the app sends
  `X-Bramble-Timezone`.

The consequence step's prompt names carry `.plans` when plans were on offer
(`consequence.life.plans`, `consequence.duet.life.plans`,
`consequence.life.you.plans`, `consequence.duet.life.you.plans`), so their share
and cost read off the `generation` log lines. A failure to store a decision's
plans logs `soon_plans_failed` with `stage` (`gate`, `record`) and the error's
code; nothing else is lost.

## Typed replies (PostHog and logs)

One server event, never the words.

- **`reply_typed`**: a reply typed in the reader's own words reached the beat
  (`POST .../answer` with `text`). `outcome`: `sent` (it answered the beat; a
  retry of the same words is never counted again), `held` (moderation flagged
  it, for the care check or as something a story can't carry: the two are
  deliberately never told apart on a person), `unchecked` (moderation couldn't
  run; nothing was kept) or `not_typable` (the beat doesn't take one: an app
  bug if it's more than a trickle). `length_bucket` (`1_20`, `21_80`,
  `81_160`, `161_280` graphemes), `surface` (the beat's first surface type:
  `imessage_notifications` or `dm_messages`, or in a life `group_messages`, a
  reply typed to a group chat; `other` or `none` would mean a
  typable beat that doesn't open on any of them, a bug) and `turn_order`. Not recorded
  for a malformed reply (400) or one refused by the throttle (`REPLY_LIMITED`).
  Like every server event, not sent for a player who turned usage data off, or
  an admin.
- **`reply_held`** log line (`{"event":"reply_held","kind":"care"|"blocked"}`),
  one per flagged reply, with no player id: how many of each, across everyone.
  `reply_flags_unavailable` (`stage`: `read`, `count`) says Redis couldn't be
  reached for the throttle, which then lets replies through to moderation.
  `typed_reply_write_failed` (`as`: the database error's code) says a passed
  reply couldn't be saved (a 500); the words are never in it, nor in the
  error sent on.

Questions it answers:

- **How many players type:** distinct people with `reply_typed` and `outcome
= 'sent'`, against people with `beat_played` on a texts or DM beat, by week.
- **How much of play is typed:** `reply_typed` `sent` over answers on beats
  that could take one. The server doesn't record typable beats shown, so read
  it against `beat_played` with `surface` `imessage_notifications` or
  `dm_messages`, an upper bound.
- **Whether moderation gets in the way:** the share of `held` and `unchecked`
  among all `reply_typed`. `unchecked` above a percent or two means
  moderation is timing out (its warnings are `reply check retrying` and
  `reply check failed`).
- **How long replies are:** `reply_typed` `sent` by `length_bucket`.

## Your pronouns (PostHog)

One server event, never the pronouns themselves.

- **`you_pronouns_set`**: the player set their own pronouns
  (`PUT /api/v1/me/pronouns`). `source`: `onboarding`, `settings` or `ask`
  (the screen that asked; `settings` when the app didn't say). Like every
  server event, not sent for a player who turned usage data off, or an admin.

Questions it answers:

- **How many players say:** distinct people with `you_pronouns_set`, against
  new players, by `source`.
- **Whether the ask works:** `you_pronouns_set` with `source = 'ask'`, against
  players who saw it (the app's own event).

Which pronouns people choose is deliberately not counted.

## The life game: dealing a life (PostHog and logs)

Three server events, each with `rarity` (`common`, `rare`, `legendary`),
`rerolls_used` (0, 1 or 2) and `guest`. Never a name, a place or a word of the
sheet. Sent only for iPhone builds at or above `MIN_IOS_BUILD_FOR_LIVES` (62).

| Event           | When                                                                                  |
| --------------- | ------------------------------------------------------------------------------------- |
| `life_dealt`    | A new deal was made (not when an open deal is read again). `rerolls_used` is 0        |
| `life_rerolled` | A re-roll dealt a new life. `rarity` is the new life's; `rerolls_used` is 1 or 2      |
| `life_started`  | The deal was started. `rarity` is the started life's; `rerolls_used` how many it took |

Playing a life (unit B2a):

| Event                 | Properties                                                                                 | When                                               |
| --------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `beat_played`         | as for a story, plus `life: true`                                                          | A situation in a life is written                   |
| `life_outcome_rolled` | `tier` (`great`, `fine`, `bad`, `disaster`), `risk` (`safe`, `some`, `risky`), `long_shot` | A choice in a life is first saved, and rolled      |
| `stat_moved`          | `bar` (`happiness`, `health`, `money`, `reputation`), `direction` (`up`, `down`)           | A choice's outcome moved a bar, once per bar moved |

Unit B2b adds:

| Event                | Properties                              | When                                                         |
| -------------------- | --------------------------------------- | ------------------------------------------------------------ |
| `beat_played`        | `fork: true` (absent on any other beat) | The situation written is a big fork                          |
| `life_person_joined` | `n` (1 or 2)                            | An outcome brought that many new people into the life's cast |

Unit B3 adds (stages, endings, deaths):

| Event                 | Properties                                                               | When                                                      |
| --------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------- |
| `stage_ended`         | `stage` (1–5), `situations` (how many the stage held)                    | A stage's turning point was answered                      |
| `stage_started`       | `stage` (2–6), `how` (`countdown`, `tap`)                                | The next stage's first situation was written              |
| `life_ended`          | `reason` (`old_age`, `health`, `accident`), `age`, `stage`, `situations` | A life ended                                              |
| `life_ending_written` | `reason`, `age`, `stage`, `ambition_met`                                 | The finished life's page was written                      |
| `life_cast_died`      | `n` (1)                                                                  | A situation in which someone in the cast died was written |
| `push_sent`           | `kind: life_waiting`                                                     | "your life is waiting." was sent                          |

- **How many lives end early?** `life_ended` where `reason` isn't `old_age`,
  over all `life_ended`. The rules are tuned for about one in five
  (`life-end.test.ts`'s simulation, with no writer in it: 18.9%, of which
  accidents 18.8% and health 0.1%); `FATAL_CHANCE` is the one constant to
  turn, and a tuning number only. `health`'s real share depends on how often
  the outcome writer moves the health bar, which no constant sets: read
  `life_ended` by `reason`, and if `health` is far from a fifth of early
  ends, that is where to look. `age` and `stage` say where.
- **Where do stages end?** `stage_ended`'s `situations`: 12 to 16 (13 to 16 in
  the second stage). All 16s means the writer isn't landing turning points.
- **Do people cross a break?** `stage_started` over `stage_ended`, by stage,
  and `how`.
- **Ambitions met**: `life_ending_written` by `ambition_met`.
- Never a name, a cause in words, who died or who was closest.
- A finished life's page that was thrown away logs `life_writing_rejected` with
  `what: ending` (`reason`: `twist` or `moderation:<category>`).

- `beat_played`'s `surface` can now be `group_messages` on a life's beat, and
  any of a story's surfaces.
- **Do forks land?** `beat_played` where `fork` over all life beats, per stage
  of play: about 2–3 in every 12–16. Never which option, its hint or its fact.
- **How fast do casts grow?** `life_person_joined` summed per person. Never a
  name or what they are.
- The log line `life_writing_rejected` gains reasons: `child_romance`,
  `family_romance`, `minor_romance`, `adult_romance` and
  `unknown_age_romance` (a romantic choice the server refused by who it was
  toward, or, for a choice that named nobody in the life, by who the beat was
  from: a child of the life, or only people the age rules forbid), and `fork_hint` / `fork_options` (a due fork written again because
  a hint couldn't be shown, or its options couldn't be used). `attempt` can
  pass 3: an overshoot on the last write earns one more, once, and so does a
  fork fault first seen on the last write, in either order (5 at the very
  most). An overshooting
  beat is never kept.
- Two more log lines, ids and a reason only: `life_fork_repaired` (a fork
  kept with a hint dropped after the last write) and `life_fork_given_up` (a
  fork whose options couldn't be used; its slot is used). Either one often
  means the fork prompt needs work.

- `beat_played`, `guest_beat_played` and everything counted from them (DAU,
  retention, the new-player funnel) count a life's beats as beats. Split by
  `life` to tell the two games apart; it is absent on a story's beat.
- **Is the roll fair?** `life_outcome_rolled` by `tier` within each `risk`
  should sit near the base odds (safe 10/70/18/2, some 18/47/27/8, risky
  22/28/32/18), pulled by how the character is doing.
- **Do lives spiral?** `stat_moved` by `bar` and `direction` per person.
- Never a name, a place, a line or a number of the life. The model calls are
  `generation` lines under `life.turn`, `life.consequence` and `life.stage`.
- **How often is a life's writing thrown away?** The log line
  `life_writing_rejected` (`sessionId`, `what`: `beat` or `outcome`, `reason`:
  `twist`, `age` (a jump written past 18 that the cap held under it),
  `moderation:<category>`, or `twist_made_safe` for an outcome kept with its
  words replaced; `attempt` 1–3), not a PostHog event. Watch `reason: twist`
  by attempt after the first real lives, and `twist_made_safe` most of all: it
  means a writer would not stop stating a twist, and the player got a plain
  line in place of the outcome's own.

- **Start rate**: `life_started` over `life_dealt`, per person.
- **Do people re-roll for rarity?** `life_started` by `rerolls_used`, and the
  share of `rarity` at start against at deal (74 / 21 / 5 is what the draw
  gives).
- The model call is a `generation` line under the prompt name `life.deal`. A
  writing that didn't cover the draw, or that the safety check flagged, logs
  `life_deal_unusable` with `attempt` and `reason` only. An open deal that
  couldn't be read and was replaced logs `life_deal_unreadable` with its id.

## What is deliberately not here

**Cost, stored.** The token counts are logged per call (above) but not kept
anywhere queryable, so a cost figure means reading the logs. Beats per day is
a proxy and a poor one, because a turn late in a long playthrough costs
considerably more than an early one — the consequence stage sends the whole
timeline. Persisting those counts is what would turn every query above into a
figure in pounds.
