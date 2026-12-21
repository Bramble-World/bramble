import { readMarks } from '@/lib/life/marks';
import type { StageBreak } from '@/lib/life/stage-end';
import { START_AGE } from '@/lib/life/stages';
import type { EndedLife } from '@/lib/services/life/ending.service';
import type { CastDeath } from '@/lib/services/life/deaths.service';
import type { GroupMessage, GroupThread } from '@/lib/phone/group-texts';
import { env } from '@/env';
import type { PublicPerson } from '@/lib/services/persons/persons.types';
import type { CharacterRole, PublicStoryline } from '@/lib/services/storylines/storylines.types';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';
import type { BeatDraft } from '@/lib/services/generation/beat-draft';
import { withoutLifeSurfaces, withoutPhoneApps, type ResolvedSurface } from '@/lib/surfaces';
import type { LifeSheet } from '@/lib/life/deal/sheet';
import type { Life, LifeNow, OpenDeal } from '@/lib/services/life/deal.service';
import type { LifeResult } from '@/lib/life/play';
import { LIFE_STAGES } from '@/lib/life/stages';
import { statCells } from '@/lib/life/your-life';
import type { PublicImport } from '@/lib/services/imports/imports.types';
import type { Energy } from '@/lib/services/sessions/energy.service';
import type { WorldEvent } from '@/lib/services/world/world.types';
import { failureIsRetryable } from '@/lib/services/imports/imports.types';
import type {
  AnsweredTurnView,
  BeatDraftView,
  ArcView,
  ChoiceView,
  EnergyView,
  CurrentPlaythroughView,
  ImportView,
  PersonDetailView,
  PersonView,
  SessionStateView,
  WorldEventView,
  SessionView,
  WaitingView,
  StorylineDetailView,
  SurfaceView,
  TurnView,
  NextStoryView,
  NextStatusView,
  EndingStatusView,
  EndingView,
  PersonStandingView,
  RememberedView,
  CastMemberView,
  PhoneDmMessageView,
  LifeBarsView,
  LifeDealView,
  LifeSheetView,
  DealtLifeView,
  PhoneDmThreadSummaryView,
  PhoneDmThreadView,
  PhoneTextThreadSummaryView,
  PhoneTextThreadView,
  PhoneGroupMessageView,
  PhoneGroupThreadSummaryView,
  PhoneGroupThreadView,
  PostEmailView,
  MoneyView,
  PhoneTabView,
  PhoneTabEntryView,
  PhonePlanView,
  PhoneSoonView,
  LifePersonView,
  LifeView,
  YourLifeView,
  EpisodeBreakView,
  EpisodeView,
  LifeCharacterView,
  DiedView,
  LifeEndView,
  LifeEndingView,
  LifeResultView,
  PastLifeView,
  StageBreakView,
  LifeStageView,
} from './views.types';
import type { DmMessage, DmThread } from '@/lib/phone/dms';
import type { PostEmail } from '@/lib/post/post';
import type { TabEntry } from '@/lib/phone/tab/ledger';
import type { TabHistory, TabPlan } from '@/lib/services/phone/tab.service';
import { dollars } from '@/lib/surfaces/bank.surface';
import type { CalendarPlan } from '@/lib/phone/soon/calendar';
import type { SoonMonth } from '@/lib/services/phone/soon.service';
import { timeLabel } from '@/lib/phone/soon/dates';
import type { YourLife } from '@/lib/services/life/your-life.service';
import { EPISODES_PER_STORY } from '@/lib/services/generation/story-phase';
import { beatIsTypable, TYPED_REPLY_MAX_GRAPHEMES } from '@/lib/services/sessions/typed-reply';
import type { StoredEnding } from '@/lib/endings/ending';
import type { Remembered, StandingOnScreen } from '@/lib/life/on-screen';
import type { LifePerson, PeopleInYourLife } from '@/lib/life/your-people';
import type { PersonLifeFacts } from '@/lib/services/life/cast-facts.service';
import type { TabCategory } from '@/lib/phone/tab/category';
import type { PersonLifeFactsView } from './views.types';

/**
 * Pure functions from domain types to wire types.
 *
 * No database access, on purpose: it keeps them testable against plain object
 * literals, which is what makes the forbidden-key test in `views.test.ts` cheap
 * enough that it actually stays maintained. Anything needing a playhead read is
 * the service's job, not a view's — a view decides *shape*, never *visibility*.
 *
 * Every field is assigned. Never spread. See `views.types.ts` for why.
 */

/** ISO, or null. Dates never reach the client as `Date`. */
const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

export function personView(person: PublicPerson): PersonView {
  return {
    id: person.id,
    name: person.name,
    isSelf: person.isSelf,
  };
  // voiceProfile is deliberately absent: `sampleTurns` is model-authored
  // imitation of a real person's messages, shown to the person who received
  // them.
}

export function choiceView(
  choice: TurnWithChoices['choices'][number],
  client?: ClientSurfaces
): ChoiceView {
  return {
    id: choice.id,
    label: choice.label,
    description: choice.description,
    reply: choice.reply,
    // What it does in a phone app, only for an app that can show phone apps:
    // any other is never offered an act it can't show (and is never sent the
    // surface it acts on). `surface` is already its index among the resolved
    // surfaces, which are exactly the ones such an app is sent.
    act:
      client?.phoneApps && choice.act
        ? { type: choice.act.type, surface: choice.act.surface }
        : null,
    typed: choice.typed ?? false,
    // A big fork's option (the life game): its hint, only on a fork and only
    // for an app that plays lives. Every other choice has no such key.
    ...(client?.lives && choice.hint ? { hint: choice.hint } : {}),
  };
  // orderIndex is absent: the array order IS the order. Shipping both invites a
  // client that sorts by one and renders the other.
}

export function surfaceView(surface: ResolvedSurface): SurfaceView {
  switch (surface.type) {
    case 'imessage_notifications':
      return {
        type: surface.type,
        clockTime: surface.clockTime,
        dateLabel: surface.dateLabel,
        notifications: surface.notifications.map((notification) => ({
          sender: {
            id: notification.sender.id,
            name: notification.sender.name,
            isSelf: notification.sender.isSelf,
          },
          text: notification.text,
        })),
      };
    case 'dm_messages':
      return {
        type: surface.type,
        clockTime: surface.clockTime,
        dateLabel: surface.dateLabel,
        sender: {
          id: surface.sender.id,
          name: surface.sender.name,
          isSelf: surface.sender.isSelf,
        },
        messages: surface.messages.map((message) => ({ text: message.text })),
      };
    case 'bank_transaction':
      return {
        type: surface.type,
        kind: surface.kind,
        person: surface.person
          ? { id: surface.person.id, name: surface.person.name, isSelf: surface.person.isSelf }
          : null,
        merchant: surface.merchant,
        amount: moneyView(surface.amountCents),
        note: surface.note,
        what: surface.what,
        eventLabel: surface.eventLabel,
        clockTime: surface.clockTime,
        dateLabel: surface.dateLabel,
      };
    // No planId: a ticket's plan is shown in tab's activity, where it's kept current.
    case 'email':
      return {
        type: surface.type,
        from: surface.from,
        fromPerson: surface.fromPerson
          ? {
              id: surface.fromPerson.id,
              name: surface.fromPerson.name,
              isSelf: surface.fromPerson.isSelf,
            }
          : null,
        timeLabel: surface.timeLabel,
        subject: surface.subject,
        body: surface.body,
      };
    case 'boarding_pass':
      return {
        type: surface.type,
        fromCode: surface.fromCode,
        fromCity: surface.fromCity,
        toCode: surface.toCode,
        toCity: surface.toCity,
        dateLabel: surface.dateLabel,
        boardsLabel: surface.boardsLabel,
        gate: surface.gate,
        seat: surface.seat,
        flight: surface.flight,
        whenLabel: surface.whenLabel,
      };
    case 'calendar_invite':
      return {
        type: surface.type,
        from: { id: surface.from.id, name: surface.from.name, isSelf: surface.from.isSelf },
        title: surface.title,
        date: surface.date,
        time: surface.time,
        timeLabel: surface.timeLabel,
        place: surface.place,
        note: surface.note,
        going: surface.going.map((person) => ({
          id: person.id,
          name: person.name,
          isSelf: person.isSelf,
        })),
        clockTime: surface.clockTime,
      };
    case 'group_messages':
      return {
        type: surface.type,
        clockTime: surface.clockTime,
        dateLabel: surface.dateLabel,
        group: { id: surface.group.id, name: surface.group.name },
        // Everyone in the group, never the reader: the senders when that is
        // all a stored beat knows.
        members: (
          surface.members ?? [
            ...new Map(
              surface.messages.map((message) => [message.sender.id, message.sender])
            ).values(),
          ]
        ).map((member) => ({ id: member.id, name: member.name, isSelf: member.isSelf })),
        messages: surface.messages.map((message) => ({
          sender: {
            id: message.sender.id,
            name: message.sender.name,
            isSelf: message.sender.isSelf,
          },
          text: message.text,
        })),
      };
  }
  // No version and no character ids: the version is a storage concern, and a
  // character id is a per-storyline casting the client has no use for.
}

/**
 * What the requesting app can show, for the surfaces it is sent. Absent means
 * an app that can't show phone apps: the safe default, so a route that forgets
 * to say never sends an older app a type it doesn't know.
 */
export type ClientSurfaces = {
  /** `clientShowsPhoneApps`: DMs (and the phone apps after them) as they are. */
  phoneApps: boolean;
  /** `clientShowsSeasonSwap`: the player's own story offered at an episode break. */
  seasonSwap?: boolean;
  /**
   * The reader may type their own replies: an account (never a guest) on an
   * app that can (`clientTypesReplies`). Absent is no: `typable` is null.
   */
  typing?: boolean;
  /**
   * `clientPlaysLives`: a life's beat carries its age, date, jump and result.
   * Absent is no: an older app is sent a life's beat as a plain beat.
   */
  lives?: boolean;
};

/**
 * The surfaces an app is sent: all of them for one that shows phone apps;
 * for any other, a DM as the same person's texts (`withoutPhoneApps`).
 */
function surfacesFor(surfaces: ResolvedSurface[], client?: ClientSurfaces): SurfaceView[] {
  // A life's own surface types (a group chat) only ever reach an app that
  // plays lives: any other is sent the same messages as texts.
  const known = client?.lives ? surfaces : withoutLifeSurfaces(surfaces);
  return (client?.phoneApps ? known : withoutPhoneApps(known)).map(surfaceView);
}

/**
 * A draft's kind for an app that can't show phone apps, as its surfaces are
 * sent (`withoutPhoneApps`): DMs as texts, money and an invite as a plain beat.
 */
function withoutPhoneAppsKind(kind: BeatDraftView['kind']): BeatDraftView['kind'] {
  if (kind === 'dm_messages') return 'imessage_notifications';
  // Sent without its surface: the beat reads from its headline, as a plain one.
  if (kind === 'bank_transaction' || kind === 'calendar_invite') return 'none';
  return kind;
}

export function beatDraftView(draft: BeatDraft, client?: ClientSurfaces): BeatDraftView {
  // A group chat's draft, for an app that doesn't play lives: texts, as its surfaces are sent.
  const kind: BeatDraftView['kind'] =
    draft.kind === 'group_messages' && !client?.lives ? 'imessage_notifications' : draft.kind;
  return {
    kind: client?.phoneApps ? kind : withoutPhoneAppsKind(kind),
    headline: draft.headline,
    surfaces: surfacesFor(draft.surfaces, client),
    narrative: draft.narrative,
  };
}

export function turnView(
  turn: TurnWithChoices,
  remembered?: Remembered[],
  client?: ClientSurfaces
): TurnView {
  const view: TurnView = {
    id: turn.id,
    headline: turn.headline,
    narrative: turn.narrativeContent,
    isEnding: turn.isEnding,
    choices: turn.choices.map((choice) => choiceView(choice, client)),
    surfaces: surfacesFor(turn.surfaces, client),
    episode: episodeView(turn),
    typable:
      client?.typing &&
      beatIsTypable(turn, { phoneApps: client.phoneApps, groups: client.lives === true })
        ? { maxLength: TYPED_REPLY_MAX_GRAPHEMES }
        : null,
  };
  // Only on the beat being shown, and only when the reader is covered: absent
  // is "not shown", `[]` is "nobody this beat".
  if (remembered) view.remembered = remembered.map(rememberedView);
  // A life's beat (the life game), for an app that plays lives: when it
  // happens, how long after the last, and what came of the choice before it.
  // Never on a story's beat, and never to an older app.
  if (client?.lives && typeof turn.age === 'number' && turn.lifeDate) {
    view.age = turn.age;
    view.date = turn.lifeDate;
    // A big fork: its choices are named options, each with a `hint`.
    if (turn.lifeKind === 'fork') view.fork = true;
    // The beat the twist comes out on: the one the server stamped the reveal with.
    if (turn.revealsTwist) view.revealsTwist = true;
    if ((turn.jumpMonths ?? 0) >= 1) view.jump = { months: turn.jumpMonths! };
    if (turn.result) view.result = lifeResultView(turn.result);
    // What the server decided this situation is: a stage's turning point, or
    // the life's last. Never the rest of the marks.
    const marks = readMarks(turn.lifeMarks);
    if (marks.endsStage) view.endsStage = true;
    if (marks.last) view.last = true;
  }
  return view;
  // No selectedChoiceId or respondedAt: an open turn has neither by definition,
  // and including them would invite null-branching on the client for a state
  // that cannot occur.
}

/** How a person sees the reader: the bar's cells and words, never the scales behind them. */
export function standingView(standing: StandingOnScreen): PersonStandingView {
  return {
    cells: standing.cells,
    line: standing.line,
    remembers: standing.remembers,
    moved: standing.moved,
  };
}

export function rememberedView(remembered: Remembered): RememberedView {
  return {
    person: {
      id: remembered.person.id,
      name: remembered.person.name,
      isSelf: remembered.person.isSelf,
    },
    memory: remembered.memory,
    turnId: remembered.turnId,
    moved: remembered.moved,
  };
  // A direction, never a delta: the note is which way, not by how much.
}

/** A beat's place in a story told in episodes, or null outside one. */
export function episodeView(turn: {
  episode?: number | null;
  endsEpisode?: boolean;
  episodeHook?: string | null;
}): EpisodeView | null {
  if (turn.episode === null || turn.episode === undefined) return null;
  const endsHere = turn.endsEpisode === true;
  return {
    number: turn.episode,
    of: EPISODES_PER_STORY,
    endsHere,
    hook: endsHere ? (turn.episodeHook ?? null) : null,
  };
}

/**
 * The break between two episodes: the latest beat (answered, not an ending)
 * ended its episode, and nothing is owed first. A reply owed comes before the
 * break (it can't happen: a beat that may end an episode never pauses).
 */
export function episodeBreakView(
  latest:
    | {
        episode?: number | null;
        endsEpisode?: boolean;
        episodeHook?: string | null;
        isEnding: boolean;
        selectedChoiceId: string | null;
        respondedAt?: Date | null;
      }
    | undefined,
  waiting: WaitingView | null,
  resumedAt: Date | null = null
): EpisodeBreakView | null {
  if (!latest || waiting || latest.isEnding || latest.selectedChoiceId === null) return null;
  if (!latest.endsEpisode || latest.episode === null || latest.episode === undefined) return null;
  // A shelved season taken up again: its break was seen before it was shelved,
  // so no second break card (the season swap).
  if (resumedAt && (!latest.respondedAt || resumedAt.getTime() >= latest.respondedAt.getTime())) {
    return null;
  }
  return {
    number: latest.episode,
    of: EPISODES_PER_STORY,
    hook: latest.episodeHook ?? null,
  };
}

export function arcView(
  storyline: PublicStoryline,
  role: CharacterRole = 'supporting',
  lastPlayedAt: Date | null = null
): ArcView {
  return {
    storylineId: storyline.id,
    title: storyline.title,
    setting: storyline.setting,
    tone: storyline.tone,
    role,
    lastPlayedAt: iso(lastPlayedAt),
    startable: storyline.status === 'ready',
  };
  // arcSummary is absent and must stay absent — it describes the whole arc
  // including unreached beats. failureReason is absent because it is
  // deliberately generic diagnostic text; the client renders a generic failure
  // from `startable`.
}

export function storylineDetailView(
  storyline: PublicStoryline,
  metCast: PublicPerson[],
  standings: ReadonlyMap<string, StandingOnScreen> = new Map(),
  /** A life's cast, for an app that plays lives (`lifeCastFacts`); null for anything else. */
  lifeFacts: ReadonlyMap<string, PersonLifeFacts> | null = null
): StorylineDetailView {
  return {
    id: storyline.id,
    title: storyline.title,
    setting: storyline.setting,
    tone: storyline.tone,
    startable: storyline.status === 'ready',
    cast: metCast.map((person) =>
      castMemberView(person, standings.get(person.id), lifeFacts?.get(person.id))
    ),
  };
  // No durationMinutes and no coverImageUrl. Neither has honest backing: a
  // story's length is a soft budget the model may overrun, so a duration would
  // be a guess. Shipping a field the
  // client renders and then removing it is a breaking change; adding one later
  // is not.
}

/**
 * One moment the reader can start playing from.
 *
 * A function rather than an inline map in the route, which is how the world nodes
 * this replaced were built — and why they were the one view the forbidden-key test
 * could not reach. Routed through here, the assertion covers it.
 *
 * The weight is passed in rather than computed: it is normalised across the whole
 * response, so no single event knows its own.
 */
export function worldEventView(event: WorldEvent, weight: number): WorldEventView {
  return {
    eventId: event.eventId,
    storylineId: event.storylineId,
    storylineTitle: event.storylineTitle,
    title: event.title,
    description: event.description,
    occurredAt: iso(event.occurredAt),
    playthrough: event.playthrough
      ? {
          sessionId: event.playthrough.sessionId,
          turnsAnswered: event.playthrough.turnsAnswered,
          lastActiveAt: event.playthrough.lastActiveAt.toISOString(),
        }
      : null,
    people: event.people.map((person) => ({
      id: person.id,
      name: person.name,
      isSelf: person.isSelf,
    })),
    score: event.score,
    weight,
  };
  // No stakes, no generationRationale, no narrativeOrder. The first two are the
  // machinery the story is written with; the third is an internal key the client
  // never needs, because a session is started from `eventId`.
}

/** A cast member, with their standing when the reader is shown one. */
function castMemberView(
  person: PublicPerson,
  standing?: StandingOnScreen,
  lifeFacts?: PersonLifeFacts
): CastMemberView {
  const view: CastMemberView = personView(person);
  if (standing) view.standing = standingView(standing);
  // In a life, for an app that plays lives: what they are to the character.
  if (lifeFacts) {
    view.relationshipType = lifeFacts.relationshipType;
    Object.assign(view, personLifeFactsView(lifeFacts));
  }
  return view;
}

/**
 * What a person in a life is, field by field (`cast-facts.ts`): never a birth
 * date, an age past 100, or the numbers behind "quiet".
 */
export function personLifeFactsView(facts: PersonLifeFacts): PersonLifeFactsView {
  return {
    kind: facts.kind,
    sinceYear: facts.sinceYear,
    ...(facts.age !== undefined ? { age: facts.age } : {}),
    ...(facts.quiet ? { quiet: true as const } : {}),
    ...(facts.texts === false ? { texts: false as const } : {}),
    ...(facts.together
      ? { together: { fromYear: facts.together.fromYear, toYear: facts.together.toYear } }
      : {}),
  };
}

export function personDetailView(input: {
  person: PublicPerson;
  relationshipType: string | null;
  arcs: Array<{ storyline: PublicStoryline; role: CharacterRole; lastPlayedAt: Date | null }>;
  standing?: StandingOnScreen | null;
  /** In a life, for an app that plays lives (`personLifeFacts`); null or absent otherwise. */
  lifeFacts?: PersonLifeFacts | null;
}): PersonDetailView {
  const view: PersonDetailView = {
    id: input.person.id,
    name: input.person.name,
    isSelf: input.person.isSelf,
    relationshipType: input.relationshipType,
    arcs: input.arcs.map((arc) => arcView(arc.storyline, arc.role, arc.lastPlayedAt)),
  };
  if (input.standing) view.standing = standingView(input.standing);
  if (input.lifeFacts) Object.assign(view, personLifeFactsView(input.lifeFacts));
  return view;
  // No arc count as a separate field: the client has the array. A count that can
  // disagree with the list it summarises is a bug waiting for pagination.
}

export function importView(row: PublicImport): ImportView {
  return {
    id: row.id,
    conversationKey: row.conversationKey,
    status: row.status,
    stage: row.stage,
    storylineId: row.storylineId,
    // Flattened from two columns into one nullable object, because "failed with
    // no code" and "not failed" are the same thing to a client and a pair of
    // independently-nullable fields invites it to check the wrong one.
    failure: row.failureCode
      ? { code: row.failureCode, retryable: failureIsRetryable(row.failureCode) }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  // startedAt is absent: it exists for the stall sweep, and a client that could
  // see it would be tempted to compute its own timeout from it.
}

/** An answered turn, with the decision that closed it. */
export function answeredTurnView(turn: TurnWithChoices, client?: ClientSurfaces): AnsweredTurnView {
  return {
    turn: turnView(turn, undefined, client),
    chosenChoiceId: turn.selectedChoiceId,
  };
  // respondedAt is absent: the client renders history as a transcript, not a
  // log, and a timestamp per decision invites a timeline nobody asked for.
}

export function currentPlaythroughView(current: {
  sessionId: string;
  storylineId: string;
  storylineTitle: string;
  turnsAnswered: number;
  lastActiveAt: Date;
  replyDueAt: Date | null;
  replyDueKind: string | null;
  /** The session's latest beat, when it can say the story is at a break. */
  latestTurn?: Parameters<typeof episodeBreakView>[0];
  resumedAt?: Date | null;
  /**
   * The life's clock, when the playthrough is a life and the app plays lives
   * (the route decides): absent for every story and every older app.
   */
  life?: { age: number; stage: number; date: string; atBreak?: boolean; ended?: boolean } | null;
}): CurrentPlaythroughView {
  const waiting = waitingView(current.replyDueAt, current.replyDueKind);
  return {
    sessionId: current.sessionId,
    storylineId: current.storylineId,
    storylineTitle: current.storylineTitle,
    turnsAnswered: current.turnsAnswered,
    lastActiveAt: current.lastActiveAt.toISOString(),
    waiting,
    episodeBreak: episodeBreakView(current.latestTurn, waiting, current.resumedAt ?? null),
    ...(current.life
      ? {
          life: {
            age: current.life.age,
            stage: lifeStageView(current.life.stage),
            date: current.life.date,
            // Only when so: between two stages, or over.
            ...(current.life.atBreak ? { stageBreak: true as const } : {}),
            ...(current.life.ended ? { ended: true as const } : {}),
          },
        }
      : {}),
  };
}

/**
 * A reply owed and not yet due, or null. Once it's due the reader may ask for
 * it (`POST .../turn` writes it), so it no longer reads as waiting. Always
 * null with the story going on (`PAUSE_STORY_GOES_ON` on): nothing is blocked.
 */
export function waitingView(
  dueAt: Date | null,
  kind: string | null,
  now = new Date(),
  goesOn: 'on' | 'off' = env.PAUSE_STORY_GOES_ON
): WaitingView | null {
  // The story goes on around the wait (pauses.ts): nothing to wait for.
  if (goesOn === 'on') return null;
  if (!dueAt || dueAt.getTime() <= now.getTime()) return null;
  if (kind !== 'soon' && kind !== 'tonight' && kind !== 'tomorrow') return null;
  return { until: dueAt.toISOString(), kind };
}

export function energyView(energy: Energy): EnergyView {
  return {
    remaining: energy.remaining,
    limit: energy.limit,
    resetsAt: iso(energy.resetsAt),
    fullAt: iso(energy.fullAt),
  };
}

export function sessionView(input: {
  id: string;
  storylineId: string;
  state: SessionStateView;
  turnsAnswered: number;
  turn: TurnWithChoices | null;
  history: TurnWithChoices[];
  endedAt: Date | null;
  next?: NextStoryView | null;
  nextStatus?: NextStatusView | null;
  ending?: StoredEnding | null;
  endingStatus?: EndingStatusView | null;
  replyDueAt?: Date | null;
  replyDueKind?: string | null;
  /** A shelved season taken up again (the season swap): its break is over. */
  resumedAt?: Date | null;
  /**
   * The player's own story offered at this episode break (the season swap),
   * for an app that shows it; absent for every other.
   */
  breakOffer?: {
    next: NextStoryView | null;
    nextStatus: 'ready' | 'preparing' | null;
    replaces: boolean;
  };
  /** Who will remember an earlier decision, for the turn on screen. Absent: not shown. */
  remembered?: Remembered[];
  /**
   * A life, for an app that plays lives (the route decides): its stage break
   * if it is at one, and how it ended once it has. Absent for every story
   * and every older app, which are sent none of these keys.
   */
  life?: { stageBreak: StageBreak | null; ended: EndedLife | null };
  /** What the requesting app can show (`ClientSurfaces`). */
  client?: ClientSurfaces;
}): SessionView {
  // Only with nothing open: a turn on screen is what to answer, whatever is owed.
  const waiting =
    input.turn || input.state === 'ended'
      ? null
      : waitingView(input.replyDueAt ?? null, input.replyDueKind ?? null);
  return {
    id: input.id,
    storylineId: input.storylineId,
    state: input.state,
    turnsAnswered: input.turnsAnswered,
    waiting,
    // Between episodes only while the next beat is still to be asked for.
    episodeBreak: withBreakOffer(
      input.state === 'awaiting_turn' && !input.turn
        ? episodeBreakView(input.history.at(-1), waiting, input.resumedAt ?? null)
        : null,
      input.breakOffer
    ),
    turn: input.turn ? turnView(input.turn, input.remembered, input.client) : null,
    endedAt: iso(input.endedAt),
    ending: input.ending ? endingView(input.ending, input.history) : null,
    endingStatus: input.endingStatus ?? null,
    next: input.next ? nextStoryView(input.next) : null,
    nextStatus: input.nextStatus ?? null,
    history: input.history.map((turn) => answeredTurnView(turn, input.client)),
    ...(input.life
      ? {
          stageBreak: input.life.stageBreak ? stageBreakView(input.life.stageBreak) : null,
          lifeEnd: input.life.ended ? lifeEndView(input.life.ended) : null,
          lifeEnding: input.life.ended ? lifeEndingView(input.life.ended) : null,
        }
      : {}),
  };
  // playheadOrder is absent: it is an internal key over events.narrativeOrder,
  // meaningless to a reader. Likewise there is no "beats left": a story's
  // length is a soft budget the model may overrun, so a total would be a lie.
}

/** The next story as the app is sent it: never its template id or origin. */
export function nextStoryView(next: NextStoryView & Record<string, unknown>): NextStoryView {
  return {
    title: next.title,
    hook: next.hook,
    openingLines: next.openingLines,
    fromPool: next.fromPool,
    fromChatGPT: next.fromChatGPT,
    withPartner: next.withPartner,
    teaser: next.teaser,
    resumes: next.resumes === true,
  };
}

/** The break, with the season swap's offer when the app shows it. */
function withBreakOffer(
  view: EpisodeBreakView | null,
  offer:
    | { next: NextStoryView | null; nextStatus: 'ready' | 'preparing' | null; replaces: boolean }
    | undefined
): EpisodeBreakView | null {
  if (!view || !offer) return view;
  return {
    ...view,
    next: offer.next ? nextStoryView(offer.next) : null,
    nextStatus: offer.nextStatus,
    replaces: offer.replaces,
  };
}

/**
 * The ending page. A key choice's colour is read from the turn it was made on,
 * so it always matches the choice the reader actually picked; one whose turn
 * can't be found is left out.
 */
export function endingView(ending: StoredEnding, history: TurnWithChoices[]): EndingView {
  const turns = new Map(history.map((turn) => [turn.id, turn]));
  return {
    title: ending.title,
    summary: ending.summary,
    keyChoices: ending.keyChoices.flatMap((choice) => {
      const turn = turns.get(choice.turnId);
      const picked = turn?.choices.find((c) => c.id === turn.selectedChoiceId);
      if (!picked) return [];
      // A typed reply has no place among the choices offered: ink, with a
      // position an app that doesn't know `typed` can still read.
      const typed = picked.typed ?? false;
      return [{ label: choice.label, position: typed ? 0 : picked.orderIndex, typed }];
    }),
    facts: {
      choices: history.length,
      storyNights: ending.storyNights,
      peopleMet: ending.peopleMet,
    },
  };
}

export function phoneDmMessageView(message: DmMessage): PhoneDmMessageView {
  return {
    from: message.from,
    text: message.text,
    at: message.at.toISOString(),
    clockTime: message.clockTime,
    dateLabel: message.dateLabel,
    storylineId: message.storylineId,
    turnId: message.turnId,
  };
}

/** A thread in the inbox. Never empty: `dmThreads` drops a thread with nothing in it. */
export function phoneDmThreadSummaryView(thread: DmThread): PhoneDmThreadSummaryView {
  return {
    person: { id: thread.person.id, name: thread.person.name, isSelf: thread.person.isSelf },
    lastMessage: phoneDmMessageView(thread.messages[thread.messages.length - 1]),
    unread: thread.unread,
  };
}

export function phoneDmThreadView(thread: DmThread, truncated: boolean): PhoneDmThreadView {
  const summary = phoneDmThreadSummaryView(thread);
  return {
    person: summary.person,
    lastMessage: summary.lastMessage,
    unread: summary.unread,
    messages: thread.messages.map(phoneDmMessageView),
    truncated,
  };
}

/** A thread in the texts app's inbox: the DM app's row, and its last message's story. */
export function phoneTextThreadSummaryView(
  thread: DmThread,
  storyTitle: string
): PhoneTextThreadSummaryView {
  return { ...phoneDmThreadSummaryView(thread), storyTitle };
}

/** One person's texts across every story, as the DM app's thread. */
export function phoneTextThreadView(
  thread: DmThread,
  storyTitle: string,
  truncated: boolean
): PhoneTextThreadView {
  return { ...phoneDmThreadView(thread, truncated), storyTitle };
}

const groupMessageView = (message: GroupMessage): PhoneGroupMessageView => ({
  from: message.from,
  sender: message.sender
    ? { id: message.sender.id, name: message.sender.name, isSelf: message.sender.isSelf }
    : null,
  text: message.text,
  at: message.at.toISOString(),
  clockTime: message.clockTime,
  dateLabel: message.dateLabel,
  storylineId: message.storylineId,
  turnId: message.turnId,
});

/** A life's group chat as the texts app's inbox lists it (the life game). */
export function phoneGroupThreadSummaryView(
  thread: GroupThread,
  storyTitle: string,
  /** Who has died in a life (`castDeaths`): they leave the members, and keep what they sent. */
  deaths: ReadonlyMap<string, unknown> = new Map()
): PhoneGroupThreadSummaryView {
  return {
    group: { id: thread.group.id, name: thread.group.name },
    people: thread.senders.map((person) => ({
      id: person.id,
      name: person.name,
      isSelf: person.isSelf,
    })),
    // Everyone in it, whether or not they have sent anything; never the dead.
    members: thread.members
      .filter((person) => !deaths.has(person.id))
      .map((person) => ({
        id: person.id,
        name: person.name,
        isSelf: person.isSelf,
      })),
    lastMessage: groupMessageView(thread.lastMessage),
    unread: thread.unread,
    storyTitle,
  };
}

/** One group chat, oldest first. */
export function phoneGroupThreadView(
  thread: GroupThread,
  storyTitle: string,
  truncated: boolean,
  deaths: ReadonlyMap<string, unknown> = new Map()
): PhoneGroupThreadView {
  return {
    ...phoneGroupThreadSummaryView(thread, storyTitle, deaths),
    messages: thread.messages.map(groupMessageView),
    truncated,
  };
}

/** One past email in post's inbox. */
export function postEmailView(email: PostEmail): PostEmailView {
  return {
    from: email.from,
    fromPerson: email.fromPerson
      ? { id: email.fromPerson.id, name: email.fromPerson.name, isSelf: email.fromPerson.isSelf }
      : null,
    subject: email.subject,
    preview: email.preview,
    timeLabel: email.timeLabel,
    storylineId: email.storylineId,
    turnId: email.turnId,
    at: email.at.toISOString(),
    replied: email.replied,
  };
}

/** "$18.00", or with a sign for a change to the balance: "+$20.00", "−$12.00". */
export function moneyView(cents: number, signed = false): MoneyView {
  const sign = !signed || cents === 0 ? '' : cents > 0 ? '+' : '\u2212';
  return { cents, label: `${sign}${dollars(cents)}` };
}

/** tab: the balance, and the newest transactions first. Empty for a reader with no phone. */
export function phoneTabView(tab: TabHistory): PhoneTabView {
  return {
    balance: tab.balanceCents === null ? null : moneyView(tab.balanceCents, tab.balanceCents < 0),
    activity: tab.activity.map(phoneTabEntryView),
    truncated: tab.truncated,
    // A life's account only: it can be below $0 (the balance's label then
    // reads "−$120.00"). The story game's account has no such key.
    ...(tab.overdrawn !== undefined ? { overdrawn: tab.overdrawn } : {}),
  };
}

export function phoneTabEntryView(
  entry: Omit<TabEntry, 'category'> & {
    plan: TabPlan | null;
    lifeDate?: string;
    category?: TabCategory;
  }
): PhoneTabEntryView {
  return {
    id: entry.id,
    kind: entry.kind,
    status: entry.status,
    person: entry.person
      ? { id: entry.person.id, name: entry.person.name, isSelf: entry.person.isSelf }
      : null,
    merchant: entry.merchant,
    note: entry.note,
    what: entry.what,
    eventLabel: entry.eventLabel,
    amount: moneyView(entry.amountCents),
    change: entry.changeCents === null ? null : moneyView(entry.changeCents, true),
    at: entry.at.toISOString(),
    settledAt: iso(entry.settledAt),
    clockTime: entry.clockTime,
    dateLabel: entry.dateLabel,
    plan: entry.plan ? { id: entry.plan.id, title: entry.plan.title, date: entry.plan.date } : null,
    storylineId: entry.storylineId,
    turnId: entry.turnId,
    // In a life: the life's date it happened on, to show in place of `at`.
    ...(entry.lifeDate ? { lifeDate: entry.lifeDate } : {}),
    // In a life: what kind of money it was (`tab/category.ts`).
    ...(entry.category ? { category: entry.category } : {}),
  };
  // No session id: the story is what's shown, and a session is a storage detail.
}

export type * from './views.types';

/** "who's in your life?": the two sections, in the reader's words, never the tiers behind them. */
export function lifeView(
  life: PeopleInYourLife,
  /** The life being lived, for an app that plays lives (`currentLifeFacts`); null otherwise. */
  lifeFacts: ReadonlyMap<string, PersonLifeFacts> | null = null
): LifeView {
  const person = (one: LifePerson) => lifePersonView(one, lifeFacts?.get(one.personId));
  return {
    yourPeople: life.yourPeople.map(person),
    aroundYou: life.aroundYou.map(person),
  };
  // No tier, no count and no "more": the sections are the tiers, said in the
  // reader's words, and a count could disagree with the list.
}

export function lifePersonView(person: LifePerson, lifeFacts?: PersonLifeFacts): LifePersonView {
  return {
    person: { id: person.personId, name: person.name, isSelf: false },
    relationshipType: person.relationshipType,
    lastSeenIn: person.lastSeenIn.title,
    standing: standingView(person.standing),
    // Someone in the life being lived, for an app that plays lives.
    ...(lifeFacts ? personLifeFactsView(lifeFacts) : {}),
  };
  // No storyline id or date for "last seen in": the title is what's shown. No
  // texts: they stay with their story.
}

/** The life screen ("your life"): cells and words, never the numbers behind them. */
export function yourLifeView(life: YourLife): YourLifeView {
  return {
    // Field by field: a scale's number never rides along with its cells.
    stats: {
      mood: {
        cells: life.stats.mood.cells,
        word: life.stats.mood.word,
        moved: life.stats.mood.moved,
      },
      social: {
        cells: life.stats.social.cells,
        word: life.stats.social.word,
        moved: life.stats.social.moved,
      },
    },
    current: life.current && {
      sessionId: life.current.sessionId,
      storylineId: life.current.storylineId,
      title: life.current.title,
      episode: life.current.episode,
      episodes: life.current.episodes,
    },
    timeline: life.timeline.map((story) => ({
      sessionId: story.sessionId,
      storylineId: story.storylineId,
      title: story.title,
      line: story.line,
      endedAt: story.endedAt.toISOString(),
    })),
  };
}

/** soon's month (`GET /api/v1/me/phone/soon`). */
export function phoneSoonView(month: SoonMonth): PhoneSoonView {
  return {
    month: month.month,
    today: month.today,
    timeZone: month.timeZone,
    plans: month.plans.map(phonePlanView),
    comingUp: month.comingUp.map(phonePlanView),
    earlier: month.earlier.map(phonePlanView),
  };
}

export function phonePlanView(plan: CalendarPlan): PhonePlanView {
  const person = (p: { id: string; name: string; isSelf: boolean }): PersonView => ({
    id: p.id,
    name: p.name,
    isSelf: p.isSelf,
  });
  return {
    id: plan.id,
    title: plan.title,
    date: plan.date,
    time: plan.time,
    timeLabel: timeLabel(plan.time),
    place: plan.place,
    note: plan.note,
    status: plan.status,
    source: plan.source,
    from: plan.from ? person(plan.from) : null,
    people: plan.people.map(person),
    approximate: plan.approximate,
    story: {
      storylineId: plan.storylineId,
      sessionId: plan.sessionId,
      title: plan.storyTitle,
      ended: plan.storyEnded,
    },
    faded: plan.faded,
  };
  // No time zone per plan and no `startsAt`: the calendar is in the reader's
  // zone (`PhoneSoonView.timeZone`), and the instant is for the server.
}

/** A life's bars as cells: the numbers never ride along. */
export function lifeBarsView(bars: LifeSheet['bars']): LifeBarsView {
  return {
    happiness: statCells(bars.happiness),
    health: statCells(bars.health),
    money: statCells(bars.money),
    reputation: statCells(bars.reputation),
  };
}

/**
 * A dealt life's sheet. Field by field: ingredient ids, the 0–100 starting
 * bars, the twist (its label and its text) and every stage hook stay on the
 * server. The player is shown a tease in the twist's place.
 */
export function lifeSheetView(sheet: LifeSheet): LifeSheetView {
  const dealt = (part: { label: string; text: string }) => ({ label: part.label, text: part.text });
  return {
    name: sheet.name,
    gender: sheet.gender,
    pronouns: sheet.pronouns,
    rarity: sheet.rarity,
    title: sheet.title,
    premise: sheet.premise,
    hometown: { city: sheet.hometown.city, state: sheet.hometown.state },
    family: dealt(sheet.family),
    money: dealt(sheet.money),
    gift: dealt(sheet.gift),
    // Never the twist itself: the ingredient's hand-written tease.
    twist: { tease: sheet.twist.tease },
    ambition: dealt(sheet.ambition),
    cast: sheet.cast.map((member) => ({
      name: member.name,
      pronouns: member.pronouns,
      relationship: member.relationship,
      description: member.description,
    })),
    bars: lifeBarsView(sheet.bars),
    // The stages a life runs through, never what is waiting in them.
    stages: sheet.stageHooks.map((stage) => ({
      stage: stage.stage,
      fromAge: stage.fromAge,
      toAge: stage.toAge,
    })),
  };
}

/** The life on offer (`POST /api/v1/life/deal`, `.../reroll`). */
export function lifeDealView(deal: OpenDeal): LifeDealView {
  return { id: deal.id, sheet: lifeSheetView(deal.sheet), rerollsLeft: deal.rerollsLeft };
}

/** A life as it stands (`POST /api/v1/life/deal/start`). */
export function dealtLifeView(life: Life): DealtLifeView {
  return {
    storylineId: life.storylineId,
    sessionId: life.sessionId,
    age: life.age,
    stage: life.stage,
    date: life.date,
    bars: lifeBarsView(life.bars),
    sheet: lifeSheetView(life.sheet),
  };
}

/** What a choice in a life came to: field by field, so no number rides along. */
export function lifeResultView(result: LifeResult): LifeResultView {
  return {
    tier: result.tier,
    line: result.line,
    bars: result.bars.map((bar) => ({
      bar: bar.bar,
      moved: bar.moved,
      ...(bar.reason ? { reason: bar.reason } : {}),
    })),
    people: result.people.map(({ person, moved, drifted }) => ({
      person: { id: person.id, name: person.name, isSelf: person.isSelf },
      moved,
      // Time did it, not this choice: said on this result only.
      ...(drifted ? { drifted: true as const } : {}),
    })),
    empties: [...result.empties],
    // Who became the character's partner, or an ex; absent when nobody did.
    ...(result.changed?.length
      ? {
          changed: result.changed.map(({ person, kind, relationship }) => ({
            person: { id: person.id, name: person.name, isSelf: person.isSelf },
            kind,
            relationship,
          })),
        }
      : {}),
    // Who joined the life with this outcome; the key is absent when nobody did.
    ...(result.joined?.length
      ? {
          joined: result.joined.map(({ person, relationship }) => ({
            person: { id: person.id, name: person.name, isSelf: person.isSelf },
            relationship,
          })),
        }
      : {}),
    ...(result.died?.length
      ? {
          died: result.died.map(({ person, relationship, bornYear, diedYear }) => ({
            person: { id: person.id, name: person.name, isSelf: person.isSelf },
            relationship,
            bornYear,
            diedYear,
          })),
        }
      : {}),
    ...(result.loss ? { loss: true as const } : {}),
    ...(result.ended ? { ended: { reason: result.ended.reason } } : {}),
  };
}

/**
 * Marks whoever has died (the life game): `died` and `bornYear` on the view
 * of someone in `deaths`, nothing on anyone else. `idOf` says whose view it is.
 */
export function withDeath<T extends object>(
  view: T,
  personId: string,
  deaths: ReadonlyMap<string, CastDeath>
): T & DiedView {
  const death = deaths.get(personId);
  if (!death) return view;
  return {
    ...view,
    died: { year: death.died.year, month: death.died.month },
    bornYear: death.bornYear,
  };
}

/** A phone thread with someone who has died: marked, and read only. */
export function withDeadThread<T extends { person: PersonView }>(
  thread: T,
  deaths: ReadonlyMap<string, CastDeath>
): T & DiedView & { readOnly?: true } {
  if (!deaths.has(thread.person.id)) return thread;
  return { ...withDeath(thread, thread.person.id, deaths), readOnly: true as const };
}

/** A life's stage break, field by field. */
export function stageBreakView(stageBreak: StageBreak): StageBreakView {
  return {
    stage: lifeStageView(stageBreak.stage),
    nextStage: lifeStageView(stageBreak.nextStage),
    nextAge: stageBreak.nextAge,
    hook: stageBreak.hook,
    recap: {
      choices: stageBreak.recap.choices.map(({ label, line, age }) => ({ label, line, age })),
      bars: {
        happiness: stageBreak.recap.bars.happiness,
        health: stageBreak.recap.bars.health,
        money: stageBreak.recap.bars.money,
        reputation: stageBreak.recap.bars.reputation,
      },
    },
  };
}

/** A bar set in cells: never the numbers behind them. */
function barCells(bars: Record<'happiness' | 'health' | 'money' | 'reputation', number>) {
  return {
    happiness: statCells(bars.happiness),
    health: statCells(bars.health),
    money: statCells(bars.money),
    reputation: statCells(bars.reputation),
  };
}

/** How a life ended. */
export function lifeEndView(life: EndedLife): LifeEndView {
  return {
    reason: life.end.reason,
    age: life.end.age,
    stage: lifeStageView(life.end.stage),
    bars: barCells(life.end.bars),
  };
}

/** A finished life's page, or null until it is written. Never the twist itself. */
export function lifeEndingView(life: EndedLife): LifeEndingView | null {
  const { ending, end, sheet } = life;
  if (!ending) return null;
  const bars = barCells(end.bars);
  return {
    title: ending.title,
    summary: ending.summary,
    ambition: {
      label: ending.ambition.label,
      met: ending.ambition.met,
      line: ending.ambition.line,
    },
    reason: end.reason,
    cause: ending.cause,
    age: end.age,
    stage: lifeStageView(end.stage),
    bars,
    keyChoices: ending.keyChoices.map(({ label, line, age }) => ({ label, line, age })),
    closest: ending.closest
      ? {
          person: { id: ending.closest.personId, name: ending.closest.name, isSelf: false },
          relationship: ending.closest.relationship,
          died: ending.closest.died,
        }
      : null,
    twist: { tease: sheet.twist.tease, revealed: life.twistRevealed },
    share: {
      name: sheet.name,
      age: end.age,
      hometown: { city: sheet.hometown.city, state: sheet.hometown.state },
      ambitionMet: ending.ambition.met,
      bars,
      line: ending.line,
    },
  };
}

/** A finished life as one row. */
export function pastLifeView(life: EndedLife): PastLifeView {
  return {
    sessionId: life.sessionId,
    name: life.sheet.name,
    fromAge: START_AGE,
    toAge: life.end.age,
    reason: life.end.reason,
    cause: life.ending?.cause ?? life.end.phrase,
    line: life.ending?.line || null,
    endedAt: life.endedAt.toISOString(),
  };
}

/** The life a player is in (`GET /api/v1/me/life`'s `character`, `/world`'s `current.life`). */
export function lifeCharacterView(life: LifeNow): LifeCharacterView {
  const bar = (name: keyof LifeNow['bars']) => ({
    cells: statCells(life.bars[name]),
    moved: life.moved[name],
  });
  return {
    sessionId: life.sessionId,
    storylineId: life.storylineId,
    name: life.sheet.name,
    title: life.sheet.title,
    age: life.age,
    stage: lifeStageView(life.stage),
    date: life.date,
    hometown: { city: life.sheet.hometown.city, state: life.sheet.hometown.state },
    rarity: life.sheet.rarity,
    // The dealt facts and the premise, exactly as the deal showed them.
    premise: life.sheet.premise,
    family: { label: life.sheet.family.label, text: life.sheet.family.text },
    money: { label: life.sheet.money.label, text: life.sheet.money.text },
    gift: { label: life.sheet.gift.label, text: life.sheet.gift.text },
    ambition: { label: life.sheet.ambition.label, text: life.sheet.ambition.text },
    // The newest facts of the life the player was shown the making of.
    soFar: life.soFar ?? [],
    // Never the twist itself: the ingredient's hand-written tease.
    twist: {
      tease: life.sheet.twist.tease,
      revealed: life.twistRevealed,
      // Once it is out: how old they were, and what that beat came to. Never
      // the twist's stored words.
      ...(life.twistRevealed && life.twistReveal
        ? { revealedAtAge: life.twistReveal.revealedAtAge, line: life.twistReveal.line }
        : {}),
    },
    bars: {
      happiness: bar('happiness'),
      health: bar('health'),
      money: bar('money'),
      reputation: bar('reputation'),
    },
  };
}

/** A life stage by number: which it is and the ages it covers. */
export function lifeStageView(stage: number): LifeStageView {
  const ages = LIFE_STAGES.find((s) => s.stage === stage) ?? LIFE_STAGES[0];
  return { number: ages.stage, fromAge: ages.fromAge, toAge: ages.toAge };
}
