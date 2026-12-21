import type { LifeSurfaceKind } from '@/lib/surfaces';

/**
 * Every product event the server sends, and every property it may carry.
 *
 * A typed union rather than free-form strings, mirroring `AnalyticsEvent` on the
 * Mac. Two reasons, and the second is the important one:
 *
 * - A typo in an event name is a silently missing metric that nobody notices
 *   until they go looking for a chart that was never populated.
 * - **The property names are the privacy boundary.** This product's central
 *   promise is that message content is never written to a long-term store
 *   (invariants.md §1), and an analytics pipeline is a long-term store owned by
 *   someone else. Declaring the shape here means a leak has to be written into
 *   this file rather than slipped into a call site, and the allowlist test reads
 *   from the same place.
 *
 * **Properties are ids, counts, durations and enums. Never text.** No message
 * content, no transcript, no person or character names, no storyline titles, no
 * narrative, no email, no contact ref. If a property could carry a sentence
 * someone wrote, it does not belong here.
 */
import type { PickReason } from '@/lib/life/storyteller';

export type AnalyticsEvent =
  | {
      name: 'beat_played';
      properties: {
        /** Position in the session, not a count of anything the reader wrote. */
        turn_order: number;
        /** Surface *types* only — the enum, never the rendered text. */
        surfaces: string[];
        /**
         * What the beat arrived on: the first surface's type, or `none` for a
         * plain beat (including one whose surface failed its checks). The type
         * only, never its text. Recorded whatever `MORE_SURFACES` says.
         */
        surface: LifeSurfaceKind;
        /**
         * What the writer chose for this beat, before any check: differs from
         * `surface` when what it wrote failed its checks and played as none.
         * The kind only, never its text.
         */
        surface_written: LifeSurfaceKind;
        /**
         * Whether an email and a boarding pass were on offer for this beat
         * (`MORE_SURFACES` covers the player, their app shows them, and it
         * isn't the first story).
         */
        more_surfaces: boolean;
        /**
         * Whether DMs and tab were on offer for this beat (`PHONE_APPS` covers
         * the player, their app shows them, an account, not the first story).
         */
        phone_apps: boolean;
        /** Whether the extracted script has run out and the model is inventing. */
        beyond_script: boolean;
        /** Whether this playthrough began at a moment the reader picked. */
        started_from_event: boolean;
        generation_ms: number;
        /**
         * From the request reaching the server to the beat being written: the
         * writing plus anything settled first. What the player waited, less the network.
         */
        wait_ms: number;
        /**
         * Streamed only: from the request reaching the server to the first
         * piece of the beat (its headline or first text) being sent.
         */
        first_part_ms?: number;
        /** Where the story came from; `none` for one not from the pool (a guest's opening, a Mac import). Never which one. */
        origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet' | 'none';
        /** On the first story only: its length in the 5-or-10 test (story-phase.ts). */
        first_story_beats?: number;
        /** In a story told in episodes only: which episode the beat is in, 1–4 (story-phase.ts). */
        episode?: number;
        /** While the pauses test runs, which half this player is in (pauses.ts). */
        pauses_arm?: 'pauses' | 'none';
        /** With `pauses_arm`: the pause rule (`required` since 2026-11-29: the server picks the beat). */
        pauses_rule?: 'required';
        /** Written while a reply was pending and not yet due: the story going on around the wait (pauses.ts). */
        reply_pending?: true;
        /** A life's beat (the life game), never a story's. Absent otherwise. */
        life?: true;
        /** A life's beat that is a big fork (forks.ts). Absent otherwise. Never its options. */
        fork?: true;
      };
    }
  | {
      /**
       * Money moved in tab, the phone's bank, on a beat just written (phone
       * apps). The kind and two flags only: never the amount, the note, or who.
       */
      name: 'tab_transaction_written';
      properties: {
        kind: 'received' | 'sent' | 'request' | 'purchase';
        /** Whether the balance made anything on the beat smaller, or left it out (`fitToBalance`). */
        fitted: boolean;
        /** How many of the beat's choices act in tab (0–2: pay and decline, on a request). */
        acts: number;
      };
    }
  | {
      /**
       * A beat with a tab request was answered: by the choice that pays it,
       * the one that declines it, or another (which leaves it declined). Only
       * the first answer: a retried one is never counted again.
       */
      name: 'tab_request_answered';
      properties: { outcome: 'paid' | 'declined' | 'other' };
    }
  | {
      /**
       * soon, the phone's calendar: a plan was stored. Kinds and counts only,
       * never its title, place, date or anyone's name.
       */
      name: 'plan_added';
      properties: {
        /** A decision made it (the consequence step), or answering a calendar invite. */
        source: 'consequence' | 'invite';
        /** `planned` (a decision's), `accepted` or `declined` (an invite's answer). */
        status: 'planned' | 'accepted' | 'declined';
        /** Whether a time was said, not which. */
        has_time: boolean;
        /** Dated in UTC because the player's time zone wasn't known. */
        approximate: boolean;
        /** How many people it's with, never who. */
        people: number;
      };
    }
  | {
      /** A beat's calendar invite was answered through a choice's act (`calendar_accept` or `calendar_decline`). */
      name: 'calendar_invite_answered';
      properties: { outcome: 'accepted' | 'declined' };
    }
  | {
      /**
       * A reply typed in the reader's own words instead of a choice (typed
       * replies), once per attempt that got as far as the beat: `sent` (it is
       * the turn's answer; a retry of the same words is never counted again),
       * `held` (moderation flagged it, for care or as something a story can't
       * carry: never told apart here), `unchecked` (moderation couldn't run),
       * `not_typable` (the beat doesn't take one). A bucket of its length,
       * never the length, never the words. Not recorded for a reply refused
       * as malformed or by the throttle.
       */
      name: 'reply_typed';
      properties: {
        outcome: 'sent' | 'held' | 'unchecked' | 'not_typable';
        length_bucket: '1_20' | '21_80' | '81_160' | '161_280';
        /** What the beat opens on: texts, DMs, a life's group chat, any other surface (`other`), or none. */
        surface: 'imessage_notifications' | 'dm_messages' | 'group_messages' | 'other' | 'none';
        turn_order: number;
      };
    }
  | {
      /** A beat that pauses was answered: its reply comes later, in real time (pauses.ts). */
      name: 'reply_paused';
      properties: { delay: 'soon' | 'tonight' | 'tomorrow' };
    }
  | {
      /**
       * The reply sweep wrote a reply that was owed. `late_ms`: how long after
       * it was due. `source: 'morning'` for a morning text (morning-text.ts),
       * absent for a pause's reply.
       */
      name: 'reply_arrived';
      properties: { delay: 'soon' | 'tonight' | 'tomorrow'; late_ms: number; source?: 'morning' };
    }
  | {
      /**
       * A morning text was set for a new player who left their story
       * (morning-text.ts): someone texts them tomorrow. `source`: `reply`
       * (the person they last texted back answers), `follow_up` (the person
       * whose texts they left open texts again) or `first_text` (someone
       * texts first). `day`: whole days since their first beat, 0 to 6.
       * `open_beat`: they left a beat open, unanswered (set aside for the
       * text when it's written), rather than between beats.
       */
      name: 'morning_text_set';
      properties: {
        source: 'reply' | 'follow_up' | 'first_text';
        day: number;
        open_beat: boolean;
      };
    }
  | {
      /**
       * The reply owed since a pause was written, with the story going on
       * meanwhile (PAUSE_STORY_GOES_ON). `beats_during_wait`: beats written
       * between the pause and the reply. `set_aside`: an unanswered beat was
       * set aside for it, the reader having been away from it 10 minutes (a
       * morning text's too).
       */
      name: 'reply_landed';
      properties: {
        delay: 'soon' | 'tonight' | 'tomorrow';
        beats_during_wait: number;
        set_aside: boolean;
        /** `morning` for a morning text (morning-text.ts), absent for a pause's reply. */
        source?: 'morning';
      };
    }
  | {
      name: 'import_completed';
      properties: {
        status: 'ready' | 'failed';
        /** Present only when failed. A code, never a message. */
        failure_code?: string;
        /** Queued to terminal, in milliseconds. */
        duration_ms: number;
        /**
         * How many messages the transcript held. A count, never the messages.
         *
         * Absent when the worker never read one — the branch that adopts a
         * storyline a previous attempt had already written, and any failure
         * before the transcript was fetched. Reporting 0 there would be a
         * measurement of nothing dressed as a measurement of something.
         */
        message_count?: number;
      };
    }
  | {
      name: 'energy_depleted';
      properties: {
        limit: number;
        retry_after_s: number;
      };
    }
  /*
   * The iPhone's guest onboarding. `save_shown` and `save_not_now` belong to the
   * same funnel but happen only on the device, so the app sends those itself.
   */
  | {
      name: 'onboarding_opened';
      properties: {
        /** Which scripted opening was shown — an id from `openings.ts`, never its text. */
        opening_id: string;
      };
    }
  | {
      name: 'person_named';
      properties: {
        /** The chip the guest picked. An enum; the name they typed never ships. */
        relationship: 'ex' | 'old_friend' | 'crush' | 'boss' | 'sibling';
        /** Whether they chose pronouns or skipped. Not which ones. */
        pronouns_given: 'yes' | 'no';
        /** Why the texter is texting at 1:47 AM (premises.ts). An enum. */
        premise:
          | 'wedding'
          | 'moving_away'
          | 'just_broke_up'
          | 'saw_you_tonight'
          | 'found_the_photo';
      };
    }
  /*
   * The life game (unit B1): a life is dealt, re-rolled and started. The tier
   * and counts only: never the character's name, the town, or a word of the sheet.
   */
  | {
      name: 'life_dealt';
      properties: {
        /** The dealt life's rarity tier. An enum. */
        rarity: 'common' | 'rare' | 'legendary';
        /** Re-rolls used on this deal so far: 0 when it's first dealt. */
        rerolls_used: number;
        /** Whether it was dealt before signing up. */
        guest: boolean;
      };
    }
  | {
      name: 'life_rerolled';
      properties: {
        /** The tier of the life the re-roll dealt. */
        rarity: 'common' | 'rare' | 'legendary';
        /** Re-rolls used on this deal, this one included: 1 or 2. */
        rerolls_used: number;
        guest: boolean;
      };
    }
  | {
      name: 'life_started';
      properties: {
        /** The tier of the life that was started. */
        rarity: 'common' | 'rare' | 'legendary';
        /** How many re-rolls it took to get there: 0 to 2. */
        rerolls_used: number;
        guest: boolean;
      };
    }
  | {
      /**
       * A choice in a life was rolled (the life game, `roll.ts`): once per
       * answered choice, in the answer's transaction. The tier and how it was
       * rolled only: never the choice, the situation or anyone's name.
       */
      name: 'life_outcome_rolled';
      properties: {
        tier: 'great' | 'fine' | 'bad' | 'disaster';
        /** How risky the writer marked the choice. */
        risk: 'safe' | 'some' | 'risky';
        /** Whether it was a risky choice's long shot coming off. */
        long_shot: boolean;
      };
    }
  | {
      /**
       * A choice's outcome brought someone new into a life (a partner, a
       * boss, a child, a friend). How many only: never who, never what they
       * are to the character.
       */
      name: 'life_person_joined';
      properties: {
        /** How many joined with this outcome: 1 or 2. */
        n: number;
      };
    }
  | {
      /**
       * A life stage ended (the life game, unit B3): its turning point was
       * answered and its outcome settled. Which stage and how many
       * situations it held: never what happened in it.
       */
      name: 'stage_ended';
      properties: { stage: number; situations: number };
    }
  | {
      /** The next life stage started from its break: which, and how the player went on. */
      name: 'stage_started';
      properties: { stage: number; how: 'countdown' | 'tap' };
    }
  | {
      /**
       * A life ended. Why (a fixed code), the age and stage reached, and how
       * many situations it held: never the cause in words.
       */
      name: 'life_ended';
      properties: {
        reason: 'old_age' | 'health' | 'accident';
        age: number;
        stage: number;
        situations: number;
      };
    }
  | {
      /**
       * A life's ending page was written: why it ended, and whether the dealt
       * ambition was judged met. Never a word of the page.
       */
      name: 'life_ending_written';
      properties: {
        reason: 'old_age' | 'health' | 'accident';
        age: number;
        stage: number;
        ambition_met: boolean;
      };
    }
  | {
      /** Someone in a life's cast died as the character aged. How many only: never who. */
      name: 'life_cast_died';
      properties: { n: number };
    }
  | {
      /**
       * One of a life's four bars moved with a choice's consequences: one
       * event per bar that moved. Which bar and which way only: never by how
       * much, and never why.
       */
      name: 'stat_moved';
      properties: {
        bar: 'happiness' | 'health' | 'money' | 'reputation';
        direction: 'up' | 'down';
      };
    }
  | {
      name: 'guest_beat_played';
      properties: {
        /** 1 for the scripted beat, 2 and 3 for the written ones. */
        n: number;
      };
    }
  | {
      name: 'signup_completed';
      properties: {
        /** How they signed up, as the app reports it. Absent when it did not say. */
        method?: 'apple' | 'passkey' | 'email';
        /** Whether the guest story joined an account that already existed. */
        merged: boolean;
      };
    }
  | {
      name: 'story_ended';
      properties: {
        /** How many beats the story took, the ending included. */
        turns: number;
        /**
         * Whether the model chose to end it, or the length cap made it; `early`
         * for one that ended before its closing window, after someone blocked
         * the reader (`mayEndEarly`, story-phase.ts).
         */
        phase: 'closing' | 'must_end' | 'early';
        /** Where the story came from; `none` for one not from the pool. Never which one. */
        origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet' | 'none';
        /** On the first story only: its length in the 5-or-10 test (story-phase.ts). */
        first_story_beats?: number;
        /** The first story told as a season (ends at episode 4, not beat 5). Absent otherwise. */
        first_season?: true;
      };
    }
  | {
      name: 'next_story_started';
      properties: {
        /** Where the pool story came from. Never which one, and never its author. */
        origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet';
        /** The countdown ran out, the reader tapped "begin now", or began it later from the notebook. */
        how: 'countdown' | 'begin_now' | 'later';
        /** Started recast with the reader's own people (src/lib/services/life/recast.service.ts). Never who. */
        recast: boolean;
        /**
         * Why the storyteller picked it (src/lib/life/storyteller.ts): `chatgpt`,
         * `duet`, `repair`, `relief`, `twist`, `fit` or `deck`. Only for players
         * `STORYTELLER` covers. Never who a repair arc was for.
         */
        storyteller?: PickReason;
        /** Told in four episodes with breaks (story-phase.ts), as `EPISODES` decided when it started. */
        episodic: boolean;
        /**
         * Where it was started from: a story's `ending`, or an `episode_break`
         * (the season swap: their own story taken at a season's break).
         */
        from: 'ending' | 'episode_break';
        /** A season shelved for their own story, taken up again (no new story copied). */
        resumed: boolean;
      };
    }
  | {
      /**
       * The season swap: a pool season put on the shelf at an episode break
       * for the player's own story from ChatGPT. Codes only.
       */
      name: 'season_shelved';
      properties: {
        /** The episode it was shelved after (1–3). */
        episode: number;
        origin: 'seed' | 'reborn' | 'reddit';
        /** Someone in it still owed a reply, kept for when it's resumed. */
        reply_pending: boolean;
      };
    }
  | {
      /** The season swap: the first story replaced for good by the player's own story at its break. */
      name: 'season_replaced';
      properties: { episode: number };
    }
  | {
      /** A shelved season taken up again after a story ended. */
      name: 'season_resumed';
      properties: {
        /** Episodes played before it was shelved. */
        episodes_done: number;
        /** How long it was on the shelf, bucketed. */
        days_shelved: '0' | '1' | '2-6' | '7-13' | '14-30';
      };
    }
  | {
      /**
       * An episode's last beat was written (story-phase.ts): 1–3 at a break,
       * 4 with the story's ending. Only in an episodic story.
       */
      name: 'episode_ended';
      properties: {
        /** Which episode, 1–4. */
        episode: number;
        /** Episodes in the story (4). */
        of: number;
        /** How many beats the episode took, its last included. */
        beats: number;
        /** Where the story came from: `seed`, `reborn`, `reddit` or `chatgpt`. Never which one. */
        origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet' | 'none';
        /** The first story told as a season (story-phase.ts); absent on every other story. */
        first_season?: true;
      };
    }
  | {
      /** The first beat of episode 2, 3 or 4 was written: the reader went on from a break. */
      name: 'episode_started';
      properties: {
        /** Which episode, 2–4. */
        episode: number;
        /**
         * The break's countdown ran out, the reader tapped "next episode" (the
         * default), or a morning text the reply sweep wrote opened it
         * (`morning_text`, morning-text.ts).
         */
        how: 'countdown' | 'tap' | 'morning_text';
        origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet' | 'none';
        /** The first story told as a season: "episode 2 started" for new players. Absent otherwise. */
        first_season?: true;
      };
    }
  | {
      /** The first time an account used Bramble in ChatGPT. */
      name: 'chatgpt_connected';
      properties: Record<string, never>;
    }
  | {
      /** A story was asked for from ChatGPT. Never what was sent. */
      name: 'chatgpt_story_requested';
      properties: {
        /**
         * Queued to be written, over the day's limit, flagged by moderation and
         * not kept, or (a link) nothing in it to write a story from.
         */
        outcome: 'queued' | 'limited' | 'flagged' | 'not_written';
        /** `write_my_story` in ChatGPT, or a link ChatGPT wrote, opened in the iPhone app. */
        via: 'mcp' | 'link';
        /** How many stories were queued: one at most from `write_my_story`, up to eight from a link. */
        stories: number;
        /** A link that came to nothing: how many situations the model found in it before fitting (fit.ts). */
        situations_returned?: number;
        /** The note's size band (under 200 characters, up to 1000, more) and paragraph count: never its text. */
        note_size?: 'short' | 'medium' | 'long';
        paragraphs?: number;
        /** Why the model left situations out, as codes (situations.prompt.ts `SKIP_REASONS`). */
        skipped?: string[];
        /**
         * A link whose story is its fallback (nothing else kept): `named`, or
         * `unnamed` when someone in it is kept only by their role (fit.ts).
         */
        fallback?: 'named' | 'unnamed';
      };
    }
  | {
      /** A player made an invite to a story for two. No code, no name. */
      name: 'invite_created';
      properties: Record<string, never>;
    }
  | {
      /** Someone accepted an invite: a story for two was made, for both. */
      name: 'invite_accepted';
      properties: Record<string, never>;
    }
  | {
      /**
       * The inviter's own record that their invite was accepted (`invite_accepted`
       * is the accepter's). With `invite_created` and `duet_partner_started`, the
       * inviter's funnel, without any id joining the two players.
       */
      name: 'invite_was_accepted';
      properties: Record<string, never>;
    }
  | {
      /** The other player started their side of a story for two, recorded against this one. */
      name: 'duet_partner_started';
      properties: { side: 'a' | 'b' };
    }
  | {
      /** A player started their side of a story for two: `a` the inviter's, `b` the invitee's. */
      name: 'duet_started';
      properties: { side: 'a' | 'b' };
    }
  | {
      /**
       * Something one side did that the other's character would know, queued
       * for the other side (recorded against its player). Counts and codes only.
       */
      name: 'duet_crossed';
      properties: {
        from_side: 'a' | 'b';
        held: boolean;
        count: number;
        /**
         * `queued` for what crossed; `quoted` for beats kept back because they
         * repeated a reply the reader typed (`quotesTyped`), which never cross.
         */
        outcome: 'queued' | 'quoted';
      };
    }
  | {
      /** A crossing reached the other player's beat. */
      name: 'duet_crossing_delivered';
      properties: Record<string, never>;
    }
  | {
      name: 'story_reported';
      properties: {
        /** The reason the reader picked: a code, never their words or the story's. */
        reason: 'harmful' | 'sexual' | 'hateful' | 'self_harm' | 'real_person' | 'other';
        /** Where the story came from; `none` for a story that is not from the pool. Never which one. */
        origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet' | 'none';
      };
    }
  | {
      /**
       * The player set their own pronouns (`PUT /api/v1/me/pronouns`). Where
       * from, never which: the value itself is never in analytics.
       */
      name: 'you_pronouns_set';
      properties: { source: 'onboarding' | 'settings' | 'ask' };
    }
  | {
      name: 'push_sent';
      properties: {
        /** An enum: what a notification says is decided by this, and never stored. */
        kind:
          | 'battery_back'
          | 'story_waiting'
          | 'story_ready'
          | 'reply_arrived'
          | 'duet_moved'
          | 'invite_accepted'
          | 'life_waiting';
        /**
         * For story_waiting: which wording went (push.policy.ts). Never the
         * words or a count. `texts` and `choice` only until 2026-12-08, when
         * the wording test ended.
         */
        copy?: 'today' | 'episode';
        /**
         * Whether the player's play window (the three hours they usually
         * play, from their answers' local hours over two weeks; push.policy.ts)
         * was known when it went. Since 2026-12-08.
         */
        window_known?: boolean;
        /**
         * Hours between the local hour it went and the window's start, the
         * short way round the clock (0–12); null without a window.
         */
        hours_from_window?: number | null;
      };
    };

export type AnalyticsEventName = AnalyticsEvent['name'];

/**
 * Every property key any event is allowed to carry.
 *
 * Derived by hand rather than from the types, because the point is to be a
 * second, independent statement of what may ship — a list generated from the
 * same types it checks would agree with them by construction and prove nothing.
 * The test asserts real captured events against this.
 */
export const ALLOWED_PROPERTY_KEYS = [
  'turn_order',
  'surfaces',
  'surface',
  'surface_written',
  'more_surfaces',
  'phone_apps',
  'beyond_script',
  'started_from_event',
  'generation_ms',
  'wait_ms',
  'first_part_ms',
  'status',
  'failure_code',
  'duration_ms',
  'message_count',
  'limit',
  'retry_after_s',
  'opening_id',
  'relationship',
  'pronouns_given',
  'premise',
  'n',
  'method',
  'merged',
  'kind',
  'phase',
  'origin',
  'how',
  'turns',
  'reason',
  'outcome',
  'recast',
  'storyteller',
  'episode',
  'of',
  'beats',
  'first_season',
  'episodic',
  'fitted',
  'acts',
  'source',
  'has_time',
  'approximate',
  'people',
  'day',
  'open_beat',
  'window_known',
  'hours_from_window',
  'length_bucket',
  'rarity',
  'rerolls_used',
  'guest',
  'life',
  'fork',
  'tier',
  'risk',
  'long_shot',
  'bar',
  'direction',
  // A life's stages and its end (unit B3): numbers and a yes or no, never words.
  'stage',
  'situations',
  'age',
  'ambition_met',
] as const;
