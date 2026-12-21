/**
 * What the client actually receives.
 *
 * Separate from the `Public*` types on purpose. Those are "public" relative to a
 * database row — they drop `userId` and a few join keys — and they were never a
 * response contract. Three of them carry something a client must not see:
 *
 * - `PublicUser.clerkId` is the identity-provider join key. The only thing
 *   stopping it shipping today is that `me/route.ts` hand-picks two fields.
 * - `PublicCharacter.want` / `.avoids` and `PublicEvent.stakes` are the levers
 *   the model writes the story with — literally what each person is after and
 *   what is at risk, which is most of every beat the reader has not reached.
 * - `PublicStoryline.arcSummary` describes the whole storyline, including beats
 *   above the playhead. The app has a playhead specifically to stop that
 *   reaching the model; serving it to the reader is the same leak on a screen.
 * - `PublicEvent.generationRationale` is the model explaining its own trick.
 *
 * None of that is caught by the type system today, which is why this layer
 * exists and why every field below is assigned explicitly. A spread is not a
 * view — it is a leak with a lid on it, and it reopens the moment a new column
 * is added upstream.
 *
 * Dates are `string`, always ISO. Note for the macOS client: `toISOString()`
 * always emits milliseconds, and Swift's `JSONDecoder.iso8601` strategy rejects
 * fractional seconds — it needs `[.withInternetDateTime, .withFractionalSeconds]`.
 */

/** A person as the map and the relationship screens show them. */
export type PersonView = {
  id: string;
  name: string;
  isSelf: boolean;
};

/**
 * Someone in a life who has died (the life game), on whatever shows them to
 * an app that plays lives: People, a storyline's cast, a phone thread. They
 * stay where they were. Both keys are absent for everyone living, for every
 * story's people, and for every older app.
 */
export type DiedView = {
  /** When, on the life's clock: the year and the month (1–12). Never how. */
  died?: { year: number; month: number };
  /** The year they were born, when their age was ever known; null otherwise. Only with `died`. */
  bornYear?: number | null;
};

/**
 * One moment the reader can start playing from.
 *
 * The map of people this replaced showed no beats at all, which is why it needed
 * no judgement about spoilers. This does: the list is mostly beats the reader has
 * not reached, and naming them is the feature — you cannot offer "play from here"
 * without saying where "here" is.
 *
 * What it still must not carry is the machinery. `stakes` is the lever the model
 * writes with, literally what is at risk; `generationRationale` is the model
 * explaining its own trick; `narrativeOrder` is an internal key, and the client
 * starts a session from `eventId` so it never needs one.
 */
export type WorldEventView = {
  eventId: string;
  storylineId: string;
  /** So twenty titles are not twenty orphans with no story to belong to. */
  storylineTitle: string;
  title: string;
  /** What happened, retold. Never an excerpt of a message. */
  description: string;
  /** When it happened, if the conversation said. ISO, or null. */
  occurredAt: string | null;
  /** Who was there. People, never per-storyline characters. Reader first. */
  people: PersonView[];
  /** 1-10, as the model wrote it. */
  score: number;
  /** 0..1, normalised across this response. See `world.service`. */
  weight: number;
  /**
   * The reader's latest playthrough opened at this beat, if there is one.
   *
   * What turns "play" into "continue" on the card. Always present — `null` when
   * they have never started here — so the client branches on a value rather than
   * on a missing key.
   */
  playthrough: { sessionId: string; turnsAnswered: number; lastActiveAt: string } | null;
};

/** One playable storyline, as it appears in a list against a person. */
export type ArcView = {
  storylineId: string;
  title: string;
  /** Place and period — never `arcSummary`, which gives away the ending. */
  setting: string | null;
  tone: string | null;
  /** How this person figures in it: protagonist, antagonist, supporting. */
  role: string;
  /** Null when never played. */
  lastPlayedAt: string | null;
  startable: boolean;
};

/**
 * One person, with the arcs they appear in — screens 10 and 11.
 *
 * Carries only what is recorded. There is no hook line, no bio and no second
 * label, because there is nothing behind them: the alternative to a sparse
 * screen is a model writing a sentence about a real person the reader knows.
 */
export type PersonDetailView = DiedView & {
  id: string;
  name: string;
  isSelf: boolean;
  /** The structural fact only — "Roommates", "oldest friend". Null when unrecorded. */
  relationshipType: string | null;
  arcs: ArcView[];
  /** How they see the reader. Only someone met in the current story; absent otherwise. */
  standing?: PersonStandingView;
} & Partial<PersonLifeFactsView>;

/**
 * What someone in a life is (the life game), for an app that plays lives:
 * on a life's cast (`GET /storylines/{id}`), a person in a life
 * (`GET /people/{id}`) and the people of the life being lived
 * (`GET /people`). Absent, every key, for a story's people and for an older
 * app. Never a birth date.
 */
export type PersonLifeFactsView = {
  /**
   * What kind of person they are to the character. `ex` is a past partner.
   * Draw an unknown value as `other`.
   */
  kind: 'child' | 'family' | 'partner' | 'ex' | 'friend' | 'work' | 'other';
  /** The life's year they joined ("since 2036"). Null for the cast the life was dealt. */
  sinceYear: number | null;
  /**
   * Their age now, in whole years on the life's clock. Absent when it isn't
   * known or is past 100. Always sent for the character's child.
   */
  age?: number;
  /**
   * They've gone quiet: nobody has had a situation with them for three of the
   * life's years or more. Absent otherwise, and gone once they are seen again.
   */
  quiet?: true;
  /** The character's child, under 12: doesn't text yet. Absent for everyone who can. */
  texts?: false;
  /**
   * A partner or an ex only: the life's years it lasted. `fromYear` is null
   * when it isn't known; `toYear` is null for a partner, and for an ex whose
   * ending isn't on record.
   */
  together?: { fromYear: number | null; toYear: number | null };
};

/**
 * How a person sees the reader, as the screen shows it (life state, unit 3).
 *
 * Closeness only, and only as a 10-cell bar: trust, tension, the 0–100 scales
 * and what a person knows are never returned. Only for people met in the
 * reader's current story, and only for readers `STANDING_ON_SCREEN` covers;
 * absent otherwise.
 */
export type PersonStandingView = {
  /** 0–10 cells of the bar. Before any choice, where the relationship starts. */
  cells: number;
  /** Where they stand, in a few words. Null before one is written: show the relationship. */
  line: string | null;
  /** The one thing they'd bring up about the reader. Null until there is one. */
  remembers: string | null;
  /**
   * Which way closeness last moved: the latest recorded change for them in
   * this story. Null before any change, or when that change left closeness alone.
   * `drifting` (draw it grey, never red) while they've drifted a little for
   * not being in the reader's stories lately and no choice has moved them
   * since. A client that doesn't know a value reads it as null.
   */
  moved: 'closer' | 'further' | 'drifting' | null;
};

/** A person in a storyline's cast: who they are, and how they see the reader. */
export type CastMemberView = PersonView &
  DiedView & {
    /** Only in the reader's current story, for people met in it. See `PersonStandingView`. */
    standing?: PersonStandingView;
    /**
     * In a life, for an app that plays lives: what they are to the character,
     * in the life's own words ("mom", "girlfriend"). Absent for a story's cast.
     */
    relationshipType?: string | null;
  } & Partial<PersonLifeFactsView>;

/**
 * Someone who will remember a decision the reader made ("maya will remember
 * that"). At most one per beat; arrives with the first beat written after that
 * decision's consequences settled, normally the beat after the one it led to.
 */
export type RememberedView = {
  /** Always someone met in this story, never the reader. */
  person: PersonView;
  /** What they'll remember, in a few words, or null when the decision gave them no new memory to show. */
  memory: string | null;
  /** The answered turn whose choice they'll remember (in `history`). */
  turnId: string;
  /** Which way that choice moved how close they are, or null when it didn't. */
  moved: 'closer' | 'further' | null;
};

export type StorylineDetailView = {
  id: string;
  title: string;
  setting: string | null;
  tone: string | null;
  startable: boolean;
  /** Only people the reader has met. */
  cast: CastMemberView[];
};

export type ChoiceView = {
  id: string;
  label: string;
  /** Null when the label says enough — the schema's own words. Optional in Swift. */
  description: string | null;
  /**
   * The exact words the reader sends as a text by picking this choice, or null
   * when the choice is an action rather than a text (a call, putting the phone
   * down, waiting). Show a choice with a reply as a message ready to send, and
   * one without as an action. Null on every choice written before replies.
   * On a DM beat it is the DM the reader sends back.
   */
  reply: string | null;
  /**
   * What picking this choice does inside a phone app (pay or decline a request
   * in tab, accept or decline an invite in soon), or null. Always null for an
   * app that can't show phone apps. See `ChoiceActView`.
   */
  act: ChoiceActView | null;
  /**
   * The reader wrote this reply themselves instead of picking one: `reply` is
   * their words, `label` is "Your own reply". Only ever the answer of an
   * answered turn (never offered on an open one), and always after the
   * choices that were offered. Show it in ink, never a choice colour. False
   * for every other choice.
   */
  typed: boolean;
  /**
   * On a big fork in a life (`TurnView.fork`): one short lowercase line under
   * the option, in words ("close to home, and cheap"), never a number or odds.
   * Absent on every other choice, and for an app that doesn't play lives.
   */
  hint?: string;
};

/**
 * What a choice does in a phone app when it's picked: pay a request, accept
 * an invite. Typed per surface, and always about a surface on the same beat
 * (`surface` is its index in `TurnView.surfaces`), so the amounts, names and
 * dates live on the surface alone and never twice.
 *
 * New types arrive without a version bump; a client skips an act whose `type`
 * it doesn't know and shows the choice as it would anyway (its `label`, and
 * `reply` if any). Only ever sent to an app that can show phone apps; to any
 * other app every `act` is null.
 *
 * - Phase 2, tab (on a `bank_transaction` whose `kind` is `request`):
 *   `{ type: 'bank_pay', surface }` pays it, `{ type: 'bank_decline', surface }`
 *   turns it down.
 * - Phase 3, soon (`calendar_invite` surface): `{ type: 'calendar_accept',
 *   surface }` puts it on the calendar, `{ type: 'calendar_decline', surface }`
 *   says no.
 *
 * The act is applied by `POST .../answer`, in the same transaction as the
 * answer, so the bank's history or the calendar can never disagree with the
 * story. See docs/api-reference.md, "Choices that act in an app".
 */
export type ChoiceActView = {
  type: 'bank_pay' | 'bank_decline' | 'calendar_accept' | 'calendar_decline';
  /** The index in this turn's `surfaces` of what it acts on. */
  surface: number;
};

/**
 * A beat while it is still being written, streamed from `POST .../turn` when
 * the client asks for `text/event-stream`: only finished pieces, growing with
 * each event. Show it as it grows; the finished beat (`TurnView`, with the
 * choices) replaces it.
 */
export type BeatDraftView = {
  /**
   * `imessage_notifications` (texts are coming), `dm_messages`,
   * `bank_transaction`, `email`, `boarding_pass`, or `none` (a plain beat),
   * once the model has written it; null before. A
   * client can show a plain beat from its headline, and wait for the surface
   * otherwise. An email or a boarding pass is only ever written for an app
   * that can show it (`MIN_IOS_BUILD_FOR_MORE_SURFACES`).
   */
  kind:
    | 'imessage_notifications'
    | 'dm_messages'
    | 'bank_transaction'
    | 'email'
    | 'boarding_pass'
    | 'calendar_invite'
    // In a life only, and only for an app that plays lives (the life game).
    | 'group_messages'
    | 'none'
    | null;
  headline: string | null;
  /**
   * Finished surfaces only, in the order they will be in the finished beat:
   * each text once it's whole, an email or a boarding pass only once every
   * field of it is written. Never half a surface.
   */
  surfaces: SurfaceView[];
  /** Null until it's finished. */
  narrative: string | null;
};

export type TurnView = {
  id: string;
  /** The one-sentence hook above everything else. Null on turns from before turns had one. */
  headline: string | null;
  /** What you do or feel now. On older turns, the whole beat. */
  narrative: string;
  /**
   * The story's last beat. It offers no choices and is never answered: show it
   * as the end, then move the reader on to their next story.
   */
  isEnding: boolean;
  choices: ChoiceView[];
  /**
   * What the beat is shown on — empty for a text-only beat. Discriminated by
   * `type`; a client must skip types it does not know rather than fail, because
   * new ones are added without a version bump.
   */
  surfaces: SurfaceView[];
  /**
   * 0–1 people who will remember an earlier decision. Only on the beat being
   * shown (the open turn or ending of `POST .../turn` and `GET /sessions/{id}`),
   * for readers `STANDING_ON_SCREEN` covers; absent otherwise and in `history`.
   */
  remembered?: RememberedView[];
  /**
   * In a story told in episodes, where this beat is. Null in every other
   * story, and on every beat written before episodes. See `EpisodeView`.
   */
  episode: EpisodeView | null;
  /**
   * The reader may answer this beat in their own words instead of picking
   * (`POST .../answer` with `text`): show the compose field, taking at most
   * `maxLength` characters (graphemes). Null when they may not: a guest, an
   * app before `MIN_IOS_BUILD_FOR_TYPED_REPLIES`, an answered beat or an
   * ending, a beat that doesn't open on texts (or DMs, for an app that shows
   * phone apps), one with no choice that sends words, or one with a choice
   * that acts in an app. Always null in `history`.
   */
  typable: TypableView | null;
  /**
   * A life's beat only (the life game), and only for an app that plays lives
   * (`MIN_IOS_BUILD_FOR_LIVES`); absent on every story's beat and for every
   * older app. The character's age when this situation happens.
   */
  age?: number;
  /** With `age`: the date it is in the life, `YYYY-MM-DD`. Show it on the lock screen. */
  date?: string;
  /**
   * With `age`: time passed since the beat before, in whole months ("eight
   * months later", "three years later"). Absent for the first beat and when
   * less than a month passed.
   */
  jump?: { months: number };
  /**
   * With `age`: this situation is a big fork (which school, which job, who to
   * marry): its choices are concrete named options, each with a `hint`, and
   * the one picked becomes a permanent fact of the life. It is still rolled.
   * `true`, or absent.
   */
  fork?: true;
  /**
   * With `age`: this is the beat the life's twist comes out on (the one the
   * server stamped the reveal with, whether the writer chose the moment or
   * the server forced it). `true`, or absent.
   */
  revealsTwist?: true;
  /**
   * With `age`: what came of the choice answered just before this beat. The
   * same object `POST .../answer` returned for that choice. Absent on a
   * life's first beat, and when that choice's outcome could not be written.
   */
  result?: LifeResultView;
  /**
   * A life's beat only: this situation is its stage's turning point. Once
   * it's answered the session is at a `stageBreak`. Absent otherwise.
   */
  endsStage?: true;
  /**
   * A life's beat only: this is the life's last situation, of old age. Its
   * answer ends the life. Absent otherwise.
   */
  last?: true;
};

/**
 * What a choice in a life came to (the life game). Directions and words,
 * never a number: the bars' values and steps stay on the server.
 */
export type LifeResultView = {
  /** How it turned out. The server rolls four tiers and sends three: `fine` is `ordinary`, and a disaster is `bad`. */
  tier: 'great' | 'ordinary' | 'bad';
  /** What happened, one lowercase line. Null if none was written. */
  line: string | null;
  /** The bars that moved, and which way. `reason` is one lowercase word, when there is one. */
  bars: Array<{
    bar: 'happiness' | 'health' | 'money' | 'reputation';
    moved: 'up' | 'down';
    reason?: string;
  }>;
  /**
   * Who moved closer or further. `drifted: true`: time did it, not this
   * choice (always `further`): they faded while the life jumped past them.
   * Said once, on this result, and absent on every other entry.
   */
  people: Array<{ person: PersonView; moved: 'closer' | 'further'; drifted?: true }>;
  /** Bars this choice took to no cells at all: the next situation is a crisis about one. */
  empties: Array<'happiness' | 'health' | 'money' | 'reputation'>;
  /**
   * Who joined the life with this outcome (a partner, a boss, a child, a new
   * friend), and what each is to the character, lowercase. Absent when nobody did.
   */
  joined?: Array<{ person: PersonView; relationship: string }>;
  /**
   * Who this outcome made the character's partner (`partner`), or stopped
   * being it (`ex`), and what each is to them now, lowercase. Said once, on
   * this result. Absent when nobody did.
   */
  changed?: Array<{ person: PersonView; kind: 'partner' | 'ex'; relationship: string }>;
  /**
   * Who in the life died in the situation just answered, with the years they
   * lived (`bornYear` null when their age was never known). Absent when
   * nobody did.
   */
  died?: Array<{
    person: PersonView;
    relationship: string | null;
    bornYear: number | null;
    diedYear: number;
  }>;
  /** Someone died in the situation answered: a loss, whatever `tier` says. Absent otherwise. */
  loss?: true;
  /**
   * The life ended with this outcome, and why: `old_age`, `health` (their
   * health gave out) or `accident` (the choice was fatal). Absent otherwise.
   * The session is `ended`; read it for `lifeEnd` and `lifeEnding`.
   */
  ended?: { reason: LifeEndReasonView };
};

/** Why a life ended. */
export type LifeEndReasonView = 'old_age' | 'health' | 'accident';

/**
 * A life between two stages (the life game): the stage's turning point has
 * been answered and the next stage starts only when the app asks, with
 * `POST .../turn` and `{ "how": "countdown" | "tap" }`. Without `how` that
 * call answers `409 STAGE_BREAK` and spends nothing. Starting it costs what
 * any decision costs.
 */
export type StageBreakView = {
  /** The stage that just ended. */
  stage: LifeStageView;
  /** The stage that starts next, and the age it starts at. */
  nextStage: LifeStageView;
  nextAge: number;
  /** One lowercase line on what is coming. Always there. */
  hook: string;
  /** The stage looked back on: up to three choices that mattered, and how each bar moved over it. */
  recap: {
    choices: Array<{ label: string; line: string; age: number }>;
    bars: Record<'happiness' | 'health' | 'money' | 'reputation', 'up' | 'down' | 'level'>;
  };
};

/** How a life ended: there from the moment it ends, before its page is written. */
export type LifeEndView = {
  reason: LifeEndReasonView;
  /** The age reached, and the stage it ended in. */
  age: number;
  stage: LifeStageView;
  /** The four bars as they stood, in cells (0–10). */
  bars: Record<'happiness' | 'health' | 'money' | 'reputation', number>;
};

/**
 * A finished life's page (the life game), written a few seconds after it
 * ends: null on the session until then, with `endingStatus` saying where it
 * stands. Never the twist itself, and never a bar's number.
 */
export type LifeEndingView = {
  title: string;
  /** Three sentences. */
  summary: string;
  /** The ambition they were dealt, whether the life met it, and one line on why. */
  ambition: { label: string; met: boolean; line: string };
  reason: LifeEndReasonView;
  /** How it ended, in a plain lowercase phrase. */
  cause: string;
  age: number;
  stage: LifeStageView;
  bars: Record<'happiness' | 'health' | 'money' | 'reputation', number>;
  /** Three choices that mattered: what was picked, what it came to, and at what age. */
  keyChoices: Array<{ label: string; line: string; age: number }>;
  /** Who was closest at the end; `died` when they had died first. Null when there was nobody. */
  closest: { person: PersonView; relationship: string | null; died: boolean } | null;
  /** The twist's tease, and whether it came out in this life. */
  twist: { tease: string; revealed: boolean };
  /** What a share image needs, and nothing else. */
  share: {
    name: string;
    age: number;
    hometown: { city: string; state: string };
    ambitionMet: boolean;
    bars: Record<'happiness' | 'health' | 'money' | 'reputation', number>;
    line: string;
  };
};

/** A finished life as one row (`GET /api/v1/me/life`'s `pastLives`), newest first. */
export type PastLifeView = {
  /** The life's session: read its ending at `GET /api/v1/me/life/past/{sessionId}`. */
  sessionId: string;
  name: string;
  /** The ages lived, 16 to the age reached. */
  fromAge: number;
  toAge: number;
  reason: LifeEndReasonView;
  /** How it ended, in a plain lowercase phrase. */
  cause: string;
  /** The life in one line; null until its page is written. */
  line: string | null;
  endedAt: string;
};

/** A life stage: which of the six, and the ages it covers (`toAge` null for the last). */
export type LifeStageView = { number: number; fromAge: number; toAge: number | null };

/** One of a life's four bars: its cells (0–10), and which way its latest change in this life moved it. */
export type LifeBarView = { cells: number; moved: 'up' | 'down' | null };

/**
 * The life the player is in (`GET /api/v1/me/life`'s `character`), for an app
 * that plays lives. Fiction: the dealt character, never the player's own
 * details. Enough to say "you're 23, in tulsa." to a player coming back,
 * guest or not. Never the twist itself, a stage's hook, or a bar's number.
 */
export type LifeCharacterView = {
  sessionId: string;
  storylineId: string;
  /** The character's first name. */
  name: string;
  /** The life's short name, as on its card. */
  title: string;
  age: number;
  stage: LifeStageView;
  /** The date it is in the life, `YYYY-MM-DD`. */
  date: string;
  hometown: { city: string; state: string };
  rarity: 'common' | 'rare' | 'legendary';
  /** "How it started": the sheet's premise, as the deal showed it. */
  premise: string;
  /** The dealt facts, as the deal showed them. */
  family: LifeDealtView;
  money: LifeDealtView;
  gift: LifeDealtView;
  ambition: LifeDealtView;
  /**
   * At most the newest six facts of this life, oldest first, each a short
   * lowercase line: fork picks and what outcomes made true. Never one that
   * says the twist while it is sealed.
   */
  soFar: string[];
  /**
   * The tease, always; `revealed` once the life has played the beat where the
   * twist comes out. Never the twist's own words: the player read them in
   * that beat.
   */
  twist: {
    tease: string;
    revealed: boolean;
    /** Once revealed: how old the character was on the beat it came out on. */
    revealedAtAge?: number;
    /**
     * Once revealed: that beat's own "what happened" line, or null until its
     * choice has an outcome (or if none was written).
     */
    line?: string | null;
  };
  bars: {
    happiness: LifeBarView;
    health: LifeBarView;
    money: LifeBarView;
    reputation: LifeBarView;
  };
};

/** How a reader may type their own reply to a beat. See `TurnView.typable`. */
export type TypableView = {
  /** The most graphemes a reply may be: 280. */
  maxLength: number;
};

/**
 * A beat's place in a story told in episodes: four episodes of about five
 * beats, each ending on a hook, with a break before the next. Only pool and
 * ChatGPT stories started while episodes are on for the reader have them.
 */
export type EpisodeView = {
  /** Which episode this beat is in, 1-based. */
  number: number;
  /** How many episodes the story has (4). */
  of: number;
  /**
   * This beat ends its episode. It has choices like any beat; once it's
   * answered, show the break ("end of episode 2") instead of asking for the
   * next beat. Never true on the last episode, whose end is `isEnding`.
   */
  endsHere: boolean;
  /** With `endsHere`, the hook it ends on: one short lowercase line, or null when none was written. */
  hook: string | null;
};

/**
 * A story told in episodes is between two: its last answered beat ended an
 * episode and the next one's first beat isn't written yet. Show the break,
 * then `POST .../turn` (with `{ "how": "countdown" | "tap" }`) to go on.
 */
export type EpisodeBreakView = {
  /** The episode that just ended, 1-based. The next is `number + 1`. */
  number: number;
  of: number;
  /** The hook it ended on, or null. */
  hook: string | null;
  /**
   * The season swap: the player's own story from ChatGPT, offered at this
   * break ("keep going" starts it with `POST .../next`; "not now" plays the
   * next episode with `POST .../turn`). Only for an app that shows it
   * (`MIN_IOS_BUILD_FOR_SEASON_SWAP`); absent for every other. Null when
   * nothing is offered.
   */
  next?: NextStoryView | null;
  /**
   * Where `next` stands: `ready` (it's there), `preparing` (at a first story's
   * break, their story from the onboarding ask is still being written: read the
   * session again shortly) or null (nothing to offer: play on). Absent with
   * `next`.
   */
  nextStatus?: 'ready' | 'preparing' | null;
  /**
   * With `next` or `preparing`: not an offer. The story goes on as `next`
   * ("keep going" or the countdown, `POST .../next`), with no "not now", and
   * `POST .../turn` answers 409 `NEXT_STORY_READY`. Absent with `next`.
   */
  replaces?: boolean;
};

/**
 * Texts arriving on the reader's lock screen.
 *
 * The text is generated fiction in a met character's voice — the same kind of
 * thing the narrative has always said about them — never a message from the
 * imported conversation. That is the line between this and `voiceProfile`,
 * which stays unreturned (see "What is never returned" in docs/api-reference.md).
 */
export type ImessageNotificationsView = {
  type: 'imessage_notifications';
  /** e.g. "1:47". Null when the moment has no particular time — show the real clock. */
  clockTime: string | null;
  /** e.g. "Saturday, June 14". Null likewise. */
  dateLabel: string | null;
  /** Newest first. Never empty. Senders are always people the reader has met, never the reader. */
  notifications: Array<{ sender: PersonView; text: string }>;
};

/**
 * DMs in the phone's social app: one person's messages, arriving on the lock
 * screen like texts and opening their thread in that app. Only sent to an app
 * that can show phone apps (`clientShowsPhoneApps`); any other app is sent the
 * same messages as `imessage_notifications`. Generated fiction, like texts.
 */
export type DmMessagesView = {
  type: 'dm_messages';
  /** As on texts: e.g. "1:47", or null (show the real clock). */
  clockTime: string | null;
  /** As on texts: e.g. "Saturday, June 14", or null. */
  dateLabel: string | null;
  /** Who it's from: someone the reader has met, never the reader. */
  sender: PersonView;
  /** 1–3, newest first. Never empty. */
  messages: Array<{ text: string }>;
};

/**
 * One message in a DM thread (`GET /api/v1/me/phone/dms/{personId}`): theirs,
 * or the reply the reader sent by picking a choice.
 */
export type PhoneDmMessageView = {
  from: 'them' | 'you';
  text: string;
  /** When it was sent, for real: theirs when the beat was written, yours when you answered. */
  at: string;
  /** The story's clock and date on that beat, as on the surface (null when it had none). */
  clockTime: string | null;
  dateLabel: string | null;
  /** Which story it was in: a thread runs across every story, and changes story where this does. */
  storylineId: string;
  /** The beat it was on. */
  turnId: string;
};

/** A thread as the DM app's inbox lists it. */
export type PhoneDmThreadSummaryView = DiedView & {
  /**
   * The person has died (see `DiedView`): the thread is kept and can be
   * read, and nothing more is ever sent in it. Absent otherwise.
   */
  readOnly?: true;
  person: PersonView;
  lastMessage: PhoneDmMessageView;
  /** Their newest message is on a beat not answered yet. */
  unread: boolean;
};

/** One person's thread, across every story. */
export type PhoneDmThreadView = PhoneDmThreadSummaryView & {
  /** Oldest first: the newest `MAX_THREAD_MESSAGES` (200). */
  messages: PhoneDmMessageView[];
  /** True when older messages were left out. */
  truncated: boolean;
};

/**
 * A thread as the texts app's inbox lists it (`GET /api/v1/me/phone/texts`):
 * the DM app's shape, and the story its last message is in.
 */
export type PhoneTextThreadSummaryView = PhoneDmThreadSummaryView & {
  /** The title of the story the last message is in. */
  storyTitle: string;
};

/**
 * One message in a life's group chat (the life game): the DM message's shape,
 * and who sent it.
 */
export type PhoneGroupMessageView = PhoneDmMessageView & {
  /** Who sent it: someone in the life. Null when `from` is `you`. */
  sender: PersonView | null;
};

/**
 * A group chat as the texts app's inbox lists it: `GET /api/v1/me/phone/texts`'s
 * `groups`, only for an app that plays lives.
 */
export type PhoneGroupThreadSummaryView = {
  /** `id` is the one on the beat's `group_messages` surface: stable for the life. */
  group: { id: string; name: string };
  /** Everyone who has sent to it, never the reader. */
  people: PersonView[];
  /**
   * Everyone in the group, never the reader, whether or not they have sent
   * anything: its members as of its newest beat.
   */
  members: PersonView[];
  lastMessage: PhoneGroupMessageView;
  /** The group's newest messages are on a beat not answered yet. */
  unread: boolean;
  /** The title of the life it is in. */
  storyTitle: string;
};

/** One group chat (`GET /api/v1/me/phone/texts/groups/{groupId}`). */
export type PhoneGroupThreadView = PhoneGroupThreadSummaryView & {
  /** Oldest first: the newest 200. The reader's replies to the group are `from: "you"`. */
  messages: PhoneGroupMessageView[];
  truncated: boolean;
};

/** One person's texts, across every story: the DM thread's shape. */
export type PhoneTextThreadView = PhoneDmThreadView & {
  /** The title of the story the last message is in. */
  storyTitle: string;
};

/**
 * A plan on soon, the phone's calendar (and the desk's wall calendar), from
 * `GET /api/v1/me/phone/soon`. Generated fiction placed on the reader's real
 * calendar: the date is a real local date in their time zone.
 */
export type PhonePlanView = {
  id: string;
  /** Lowercase, short: "party at maya's". */
  title: string;
  /** The real local date, `YYYY-MM-DD`. */
  date: string;
  /** 24-hour `HH:MM`, or null when no time was said. */
  time: string | null;
  /** "9:00 pm", or null. */
  timeLabel: string | null;
  place: string | null;
  /** An invite's note, or null. */
  note: string | null;
  /**
   * `planned` (the story made it), `accepted` (the reader said yes to an
   * invite) or `past` (its day has gone by: kept, for life). A plan the reader
   * said no to is never listed.
   */
  status: 'planned' | 'accepted' | 'past';
  /** `invite` (a calendar invite, answered) or `consequence` (a decision made it). */
  source: 'invite' | 'consequence';
  /** Who invited the reader, or null. Someone they have met. */
  from: PersonView | null;
  /** Who it's with (an invite's sender first): people the reader has met, never the reader. */
  people: PersonView[];
  /** Dated in UTC because the reader's time zone wasn't known yet: the day may be off by one. */
  approximate: boolean;
  /** The story it's from. */
  story: { storylineId: string; sessionId: string; title: string; ended: boolean };
  /** Past, from a story that has ended: show it faded, naming its story. */
  faded: boolean;
};

/** soon's month: `GET /api/v1/me/phone/soon?month=YYYY-MM`. */
export type PhoneSoonView = {
  /** The month shown, `YYYY-MM`: the one asked for, or the reader's current month. */
  month: string;
  /** The reader's local date now, `YYYY-MM-DD`: the calendar's red square. */
  today: string;
  /** The reader's IANA time zone as last sent, or null (then everything is in UTC). */
  timeZone: string | null;
  /** The month's plans, by date and time. */
  plans: PhonePlanView[];
  /** From today on, soonest first, at most 20, whatever the month. */
  comingUp: PhonePlanView[];
  /** Past, newest first, at most 20, whatever the month. */
  earlier: PhonePlanView[];
};

/**
 * One of the player's past emails in post, the laptop's mail app
 * (`GET /api/v1/me/post`): an email surface on one of their own beats.
 */
export type PostEmailView = {
  /** Who it's from, as an inbox shows it: someone met, by name, or a place. */
  from: string;
  /** The person, when someone in the cast sent it; null for a place. Never the reader. */
  fromPerson: PersonView | null;
  subject: string;
  /** The body on one line, at most 120 characters, cut at a word with "…". */
  preview: string;
  /** As on the surface: the story's time it came, e.g. "1:31 am", or null. */
  timeLabel: string | null;
  /** Which story it was in. */
  storylineId: string;
  /** The beat it was on. */
  turnId: string;
  /** When it arrived, for real: when the beat was written. */
  at: string;
  /** The player answered it: they picked a choice with a `reply` on that beat. */
  replied: boolean;
};

/**
 * An email on the reader's laptop. Generated fiction, like a text. `from` is
 * the name of someone the reader has met, or a place ("study abroad office"):
 * never a person they haven't met, so it is a string rather than a `PersonView`.
 */
export type EmailView = {
  type: 'email';
  from: string;
  /**
   * The person who sent it, when someone the reader has met in this story
   * did (a circle with their initial); null for a place (a grey letter).
   * Never the reader. `from` is their name, as now.
   */
  fromPerson: PersonView | null;
  /** e.g. "1:31 am". Null when the moment has no particular time. */
  timeLabel: string | null;
  subject: string;
  body: string;
};

/** A boarding pass for a trip coming up, by the reader's passport. Names no one. */
export type BoardingPassView = {
  type: 'boarding_pass';
  /** "JFK", "new york" → "LIS", "lisbon". */
  fromCode: string;
  fromCity: string;
  toCode: string;
  toCity: string;
  /** As printed: "FRI 10/03". */
  dateLabel: string;
  /** As printed: "9:40 PM". */
  boardsLabel: string;
  gate: string;
  seat: string;
  /** "BR 214". */
  flight: string;
  /** How far off the trip is in the story: "six days from now". Null to leave it out. */
  whenLabel: string | null;
};

/**
 * Money in tab, the phone's bank: someone paid the reader (`received`), the
 * reader paid someone (`sent`), someone asks to be paid back (`request`: the
 * beat's choices pay or decline it, through their `act`), or the reader bought
 * something (`purchase`). Only sent to an app that can show phone apps; any
 * other app is sent the beat without it. Generated fiction, like a text.
 */
export type BankTransactionView = {
  type: 'bank_transaction';
  kind: 'received' | 'sent' | 'request' | 'purchase';
  /** Who it's with: someone the reader has met, never the reader. Null for a purchase. */
  person: PersonView | null;
  /** Where a purchase was made ("corner deli"). Null otherwise. */
  merchant: string | null;
  /** Always positive: what it's for, not which way it went (`kind` says that). */
  amount: MoneyView;
  /** An emoji and a few words: "🍕 pizza night". */
  note: string;
  /** Tickets: what they are ("2 tickets · ferry hall"). Null otherwise. */
  what: string | null;
  /** Tickets: when the event is ("tue, dec 15, 8 pm"). Null otherwise. */
  eventLabel: string | null;
  /** As on texts: the lock screen's clock and date, or null. */
  clockTime: string | null;
  dateLabel: string | null;
};

/** An amount of tab's money: in cents, and as tab shows it. */
export type MoneyView = {
  /** 1800 for $18.00. Signed where it's a change to the balance (−1200 for −$12.00). */
  cents: number;
  /** "$18.00", "−$12.00", "+$20.00": exactly what to show. */
  label: string;
};

/**
 * An invite in soon, the phone's calendar: someone the reader has met invites
 * them to something on a real date. The beat's choices answer it (a choice's
 * `act`: `calendar_accept`, `calendar_decline`); accepting puts it on the
 * calendar. Only sent to an app that can show phone apps; any other app is
 * sent the beat without it.
 */
export type CalendarInviteView = {
  type: 'calendar_invite';
  /** Who invited the reader: someone they have met, never the reader. */
  from: PersonView;
  /** Lowercase, short: "party at maya's". */
  title: string;
  /** The real date, `YYYY-MM-DD`, in the reader's time zone, so the calendar can place it. */
  date: string;
  /** 24-hour `HH:MM` ("21:00"), or null when no time was said. */
  time: string | null;
  /** "9:00 pm", or null. */
  timeLabel: string | null;
  place: string | null;
  /** "bring snacks or bring vibes", or null. */
  note: string | null;
  /** Who else is going: people the reader has met. Never the reader or `from`. */
  going: PersonView[];
  /** The lock screen's clock when it arrived, e.g. "1:47", or null. */
  clockTime: string | null;
};

/** Every surface the API serves. Grows one member per surface type. */
export type SurfaceView =
  | ImessageNotificationsView
  | DmMessagesView
  | BankTransactionView
  | EmailView
  | BoardingPassView
  | CalendarInviteView
  | GroupMessagesView;

/**
 * A group chat in the texts app (the life game): several people's messages in
 * one named thread. Only ever in a life, and only sent to an app that plays
 * lives; any other is sent the same messages as `imessage_notifications`.
 */
export type GroupMessagesView = {
  type: 'group_messages';
  clockTime: string | null;
  /** The life's date, as on its texts. */
  dateLabel: string | null;
  /** The thread: `id` is stable for the life, so the same group is the same thread. */
  group: { id: string; name: string };
  /**
   * Everyone in the group when the beat was written, never the reader, the
   * senders included. On a beat stored before membership was kept, the senders.
   */
  members: PersonView[];
  /** Newest first, 1–4. Senders are people in the life, never the reader. */
  messages: Array<{ sender: PersonView; text: string }>;
};

/** tab, the phone's bank (`GET /api/v1/me/phone/tab`): the balance and every transaction. */
export type PhoneTabView = {
  /** What the reader has now. Null when they have no phone (a guest, or not covered). */
  balance: MoneyView | null;
  /** Newest first: the newest `MAX_TAB_ACTIVITY` (200). */
  activity: PhoneTabEntryView[];
  /** True when older transactions were left out of `activity` (never out of `balance`). */
  truncated: boolean;
  /**
   * Only while the reader is living a life, on an app that plays lives: whether
   * that life's account is below $0. `balance` is then negative (`cents` below
   * zero, `label` "−$120.00"). It only goes below zero when the life's money
   * bar is at nothing. Absent for the story game's account, which never does.
   */
  overdrawn?: boolean;
};

/** One transaction in tab's activity, with everything its detail screen shows. */
export type PhoneTabEntryView = {
  /** Stable: the same transaction always has the same id. */
  id: string;
  kind: 'received' | 'sent' | 'request' | 'purchase';
  /**
   * `open`: a request whose beat hasn't been answered. `paid`: money moved (a
   * paid request, and every other kind). `declined`: a request answered any
   * other way than paying it.
   */
  status: 'open' | 'paid' | 'declined';
  /** Who it's with: someone the reader has met, never the reader. Null for a purchase. */
  person: PersonView | null;
  /** Where a purchase was made. Null otherwise. */
  merchant: string | null;
  /** An emoji and a few words: "🍕 pizza night". */
  note: string;
  /** Tickets: what they are, and when the event is. Null otherwise. */
  what: string | null;
  eventLabel: string | null;
  /** What it was for, always positive: "$18.00". */
  amount: MoneyView;
  /**
   * What it did to the balance, signed: "+$20.00", "−$12.00". Null when
   * nothing moved (a request still open, or declined).
   */
  change: MoneyView | null;
  /** When it arrived, for real. */
  at: string;
  /** When a request was paid or declined; for anything else, `at`. Null while open. */
  settledAt: string | null;
  /** The story's clock and date on that beat, as on the surface (null when it had none). */
  clockTime: string | null;
  dateLabel: string | null;
  /**
   * The plan in soon a ticket is for: its id, title and local date
   * (`YYYY-MM-DD`), or null. The player's own, and only one the calendar lists.
   */
  plan: { id: string; title: string; date: string } | null;
  /** Which story, and which beat: the request is that beat's surface. */
  storylineId: string;
  turnId: string;
  /**
   * Only in a life's account: the date in the life it happened on
   * (`YYYY-MM-DD`). Show it in place of `at`, which is the real moment the
   * beat was played. In a life an entry can also be what a decision's outcome
   * did to the money bar: `kind` `received` or `purchase`, `person` and
   * `merchant` both null, `note` one lowercase word ("rent", "wages") or
   * "money in" / "money out", and an `id` that starts `outcome:`.
   */
  lifeDate?: string;
  /**
   * Only in a life, on an app that plays lives: what kind of money it was,
   * for the entry's avatar. An entry an outcome wrote carries the outcome
   * writer's pick; a bank beat's follows the surface (`person` for someone in
   * the life, `shopping` for a merchant). Draw an unknown value as `other`.
   */
  category?: 'home' | 'work' | 'person' | 'shopping' | 'health' | 'other';
};

/**
 * Where a playthrough is, as three states with one remedy each.
 *
 * A client that died between answering and having consequences written, one that
 * died after, and a brand-new session are all `awaiting_turn` — deliberately the
 * same, because the remedy is identical. Every state named here is a branch the
 * client carries forever, so a state with no distinct behaviour should not be
 * one.
 */
export type SessionStateView = 'awaiting_answer' | 'awaiting_turn' | 'blocked' | 'ended';

/**
 * One conversation the reader handed over, and what became of it.
 *
 * Carries no message content and never can: the row behind it holds none
 * either, so this is not a view that drops fields for safety — the safety is in
 * the schema. `failure` is a code the client branches on, never a message: the
 * only text available at that point comes from the model or from an exception
 * wrapping the prompt, and the prompt is the transcript.
 */
export type ImportView = {
  id: string;
  conversationKey: string;
  status: 'queued' | 'running' | 'ready' | 'failed';
  /** Only set while running. Stages, not a percentage — extraction is one call. */
  stage: 'reading' | 'writing' | 'casting' | null;
  storylineId: string | null;
  failure: { code: string; retryable: boolean } | null;
  createdAt: string;
  updatedAt: string;
};

/** One turn the reader has already answered, and what they picked. */
export type AnsweredTurnView = {
  turn: TurnView;
  /**
   * Null only if the choice row was deleted out from under the turn —
   * `selected_choice_id` is `on delete set null`. Answered turns otherwise
   * always have one.
   */
  chosenChoiceId: string | null;
};

/**
 * What the reader has left to play with now.
 *
 * A denominator, which this file otherwise refuses — and the exception is worth
 * stating so nobody thinks the rule was broken. Progress denominators are banned
 * because a story's length is a soft budget, so "3 of 20" is a lie the model is
 * free to break. This is the
 * opposite case. Twenty is a real number the server enforces, and withholding it
 * would leave the client guessing when to grey out the button, or discovering
 * the limit only by being refused.
 */
export type EnergyView = {
  /** 0..limit. Turns the reader may still start right now. */
  remaining: number;
  limit: number;
  /**
   * When the next whole point arrives, ISO, or null at a full balance.
   *
   * A steady refill, not a daily reset: one point comes back every hour, up to
   * the limit, so this is within the hour (`batteryAt`).
   */
  resetsAt: string | null;
  /**
   * When the balance is full again, ISO, or null at a full balance: an hour
   * for each point missing. Additive, so older clients ignore it.
   */
  fullAt: string | null;
};

/**
 * The reader's current story, on `GET /api/v1/world`: their most recently
 * active session. The iPhone's desk resumes it (`GET /api/v1/sessions/{id}`)
 * to light the phone for its waiting beat.
 */
export type CurrentPlaythroughView = {
  sessionId: string;
  storylineId: string;
  storylineTitle: string;
  turnsAnswered: number;
  lastActiveAt: string;
  /** Someone in it replies later, in real time; see `SessionView.waiting`. */
  waiting: WaitingView | null;
  /** Between two episodes; see `SessionView.episodeBreak`. */
  episodeBreak: EpisodeBreakView | null;
  /**
   * The playthrough is a life (the life game), for an app that plays lives:
   * its clock. Absent for every story and every older app. Play it like any
   * session: `POST /sessions/{sessionId}/turn`.
   */
  life?: {
    age: number;
    stage: LifeStageView;
    date: string;
    /** The life is between two stages: read the session for its `stageBreak`. Absent otherwise. */
    stageBreak?: true;
    /**
     * The life has ended: read the session for `lifeEnd` and `lifeEnding`,
     * then deal the next (`POST /api/v1/life/deal`). It stays `current` until
     * the next life is started. Absent otherwise.
     */
    ended?: true;
  };
};

/**
 * Someone in the story replies later, in real time (the story texts you). Until
 * `until`, `POST .../turn` answers 409 `REPLY_PENDING` and writes nothing; at it
 * the server writes the reply and sends a `reply_arrived` notification. `kind`
 * says roughly when: `soon` (within the hour or so), `tonight` (a few hours) or
 * `tomorrow` (the next morning). No name: who replies is in the history.
 */
export type WaitingView = {
  until: string;
  kind: 'soon' | 'tonight' | 'tomorrow';
};

/**
 * How a finished story went: the notebook's ending page.
 *
 * Written once after the ending, from this playthrough only, so it describes
 * nothing the reader hasn't lived — which is why it may be returned when
 * `arcSummary` never is.
 */
export type EndingView = {
  /** The ending's own name. */
  title: string;
  /** Two sentences on how it went. */
  summary: string;
  /** Up to three of the reader's own choices, re-worded "you …", in story order. */
  keyChoices: Array<{
    label: string;
    /**
     * The choice's place in its beat (0-based): its colour, as on the choice
     * buttons. For a reply typed in the reader's own words it is 0, only so an
     * app that doesn't know `typed` still reads it; go by `typed` instead.
     */
    position: number;
    /** A reply in the reader's own words: show it in ink, not a choice colour. */
    typed: boolean;
  }>;
  facts: {
    /** Choices made in this story. */
    choices: number;
    /** Story nights it spanned. Null when unclear: leave it out of the line. */
    storyNights: number | null;
    /** The people met, by name. */
    peopleMet: string[];
  };
};

/** The story offered after one ends: from the pool, or the reader's own from ChatGPT. No id: `POST .../next` starts it. */
export type NextStoryView = {
  title: string;
  /** One line: the setting and the situation. */
  hook: string;
  /** Three lines from the opening, shown one at a time before play. Lowercase, at most 40 characters. */
  openingLines: string[];
  /** Written from another player's past; shows "written from someone else's past." */
  fromPool: boolean;
  /** Written for this reader from what they shared in ChatGPT; shows "made with chatgpt." */
  fromChatGPT: boolean;
  /** This reader's side of a story for two: the other player's first name, as they gave it. Null otherwise. */
  withPartner: string | null;
  /**
   * The storyteller's one line of what's coming ("ivo hasn't forgotten the
   * wedding."), for the 8 s "next" card that replaces the next-story card,
   * title page and transition. Lowercase, one short line, naming only people
   * the reader has met. Null for readers the storyteller doesn't cover: show
   * the old hand-off. For a shelved season taken up again,
   * "previously: {the hook it was shelved on}".
   */
  teaser: string | null;
  /**
   * A season the player shelved for their own story, taken up again where it
   * stopped: `POST .../next` goes back to it (no new story is copied), and its
   * next beat is the next episode's first, free. Show "previously" rather than
   * a new story's opening lines (`openingLines` is empty).
   */
  resumes: boolean;
};

export type EndingStatusView = 'ready' | 'writing' | 'unavailable';

export type NextStatusView = 'ready' | 'preparing' | 'none';

export type SessionView = {
  id: string;
  storylineId: string;
  state: SessionStateView;
  turnsAnswered: number;
  /** Someone replies later: no next beat until then. Null otherwise. See `WaitingView`. */
  waiting: WaitingView | null;
  /**
   * Between two episodes (`awaiting_turn`, the last answered beat ended an
   * episode): show the break, then ask for the next episode's first beat.
   * Null otherwise, including in every story without episodes.
   */
  episodeBreak: EpisodeBreakView | null;
  /** The open turn, or with `ended` the story's ending. */
  turn: TurnView | null;
  /** When the story ended. Null while it is still going. */
  endedAt: string | null;
  /**
   * The ending page, once the story has ended. Null while it's going, and for
   * the few seconds after the ending while it's being written: read the session
   * again shortly (each read tries again if a write failed).
   */
  ending: EndingView | null;
  /**
   * Where `ending` stands on an ended session: `ready` (it's there),
   * `writing` (not yet: read again shortly) or `unavailable` (every attempt
   * failed and none will be made: stop waiting and move on without it). Null
   * while the story is going.
   */
  endingStatus: EndingStatusView | null;
  /**
   * The story offered next, once this one has ended: the "next episode" card.
   * Null while the story is going, or when the pool has nothing new for this
   * reader. Start it with `POST .../next`.
   */
  next: NextStoryView | null;
  /**
   * Where `next` stands on an ended session: `ready` (it's there),
   * `preparing` (a story the reader asked ChatGPT for is being written and will
   * be `next`: read again later) or `none` (nothing to offer: the reader has
   * played everything there is for them; offer making one with ChatGPT). Null
   * while the story is going.
   */
  nextStatus: NextStatusView | null;
  /**
   * A life between two stages, for an app that plays lives: see
   * `StageBreakView`. Null while a stage is going; absent for every story
   * and every older app.
   */
  stageBreak?: StageBreakView | null;
  /** How the life ended, once it has (an app that plays lives). Absent for every story and older app. */
  lifeEnd?: LifeEndView | null;
  /** The finished life's page, once written (an app that plays lives). Absent for every story and older app. */
  lifeEnding?: LifeEndingView | null;
  /**
   * Everything already lived through, oldest first, excluding the open turn.
   *
   * A reader resuming a moment opened days ago needs to see the decisions they
   * have already made — without them the narrative refers to things they cannot
   * remember taking. Always present: `[]` for a session that has answered
   * nothing.
   */
  history: AnsweredTurnView[];
};

/**
 * "who's in your life?" (`GET /api/v1/people`, life state unit 5): everyone
 * the reader has met across all their stories, in two sections. Null when the
 * reader isn't shown it (a guest, or the switches don't cover them).
 *
 * The sections are named for what they mean to the reader, never for the cast
 * tiers behind them: no response says "main", "supporting", "extra", "cast"
 * or "tier". Extras are never listed.
 */
export type LifeView = {
  /** The people who matter most across the reader's stories: at most 5, most recently seen first. */
  yourPeople: LifePersonView[];
  /** The others who keep turning up: most recently seen first, at most 30. */
  aroundYou: LifePersonView[];
};

/** Someone the reader has met, as "who's in your life?" lists them. */
export type LifePersonView = DiedView & {
  /** Never the reader. */
  person: PersonView;
  /** What they are to the reader ("ex", "oldest friend"). Null when unrecorded. */
  relationshipType: string | null;
  /**
   * The title of the latest story the reader met them in (the most recently
   * played playthrough that has reached them). Their texts stay with that story
   * and aren't returned here.
   */
  lastSeenIn: string;
  /**
   * How they see the reader, across all their stories: the same shape as a
   * cast member's `standing`, except that `moved` is which way the latest
   * change in any story moved them.
   */
  standing: PersonStandingView;
};

/**
 * One of the player's own scales on the life screen ("your life", unit 7):
 * 10 cells, a word from a fixed scale and which way it last moved. The 0–100
 * number behind it is never returned.
 */
export type LifeStatView = {
  /** 0–10 cells. */
  cells: number;
  /** From a fixed scale, lowest first (see `MOOD_WORDS` and `SOCIAL_WORDS`). */
  word: string;
  /** Which way the latest change in the player's latest story moved it, or null. Never by how much. */
  moved: 'up' | 'down' | null;
};

/** `GET /api/v1/me/life`'s `life`: the notebook's "your life" page. */
export type YourLifeView = {
  stats: { mood: LifeStatView; social: LifeStatView };
  /**
   * The story the player is in now, or null between stories. In a story told
   * in episodes, `episode` (1-based, the latest beat's) and `episodes` (how
   * many, 4): "episode 3 of 4". Both null in any other story.
   */
  current: {
    sessionId: string;
    storylineId: string;
    title: string;
    episode: number | null;
    episodes: number | null;
  } | null;
  /** Finished stories, newest first, at most 50. */
  timeline: Array<{
    sessionId: string;
    storylineId: string;
    title: string;
    /** How it went for the player ("you danced"), or null when none was written. */
    line: string | null;
    endedAt: string;
  }>;
};

/**
 * A life's four bars as cells, each a whole number 0–10. Never the 0–100
 * numbers behind them.
 */
export type LifeBarsView = {
  happiness: number;
  health: number;
  money: number;
  reputation: number;
};

/** One dealt part of a life: the ingredient's own words, and how this life tells it. */
export type LifeDealtView = { label: string; text: string };

/**
 * A dealt life's sheet (the life game). Fiction: a dealt character, never the
 * player's own details. **No spoilers:** the twist is sent only as `tease`,
 * and the life stages without what is waiting in them.
 */
export type LifeSheetView = {
  /** The character's first name. */
  name: string;
  gender: 'female' | 'male' | 'nonbinary';
  pronouns: 'she' | 'he' | 'they';
  /** All three are sent; the app may show `legendary` with the rare card. */
  rarity: 'common' | 'rare' | 'legendary';
  /** A short lowercase name for this life. */
  title: string;
  /** Who the character is at 16, two or three sentences. Never gives the twist away. */
  premise: string;
  /** A real place in the United States. `state` is its two-letter code. */
  hometown: { city: string; state: string };
  family: LifeDealtView;
  money: LifeDealtView;
  gift: LifeDealtView;
  /**
   * What's waiting to come out, as one hand-written line that gives nothing
   * away ("something about your dad. you'll find out."). Never the twist.
   */
  twist: { tease: string };
  ambition: LifeDealtView;
  /** Five or six people (four at the least). */
  cast: Array<{
    name: string;
    pronouns: 'she' | 'he' | 'they';
    /** What they are to the character: "mom", "best friend", "classmate", "rival". */
    relationship: string;
    description: string;
  }>;
  /** Where the four bars start. */
  bars: LifeBarsView;
  /** The six life stages, first to last. `toAge` is null for the last. */
  stages: Array<{ stage: number; fromAge: number; toAge: number | null }>;
};

/** `POST /api/v1/life/deal` and `.../reroll`'s `deal`: the life on offer. */
export type LifeDealView = {
  id: string;
  sheet: LifeSheetView;
  /** How many re-rolls this deal has left: 2, 1 or 0. */
  rerollsLeft: number;
};

/** `POST /api/v1/life/deal/start`'s `life`: the life just started. */
export type DealtLifeView = {
  storylineId: string;
  sessionId: string;
  /** The character's age now: 16 at the start. */
  age: number;
  /** The life stage, 1–6. */
  stage: number;
  /** The date it is in the life, `YYYY-MM-DD`: the real day it started, at the start. */
  date: string;
  /** The bars as they stand now. */
  bars: LifeBarsView;
  sheet: LifeSheetView;
};
