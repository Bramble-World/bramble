import { db } from '@/index';
import { env } from '@/env';
import {
  NotFoundError,
  ReplyPendingError,
  SetAsideLostError,
  StageBreakError,
  StoryNotCurrentError,
  ValidationError,
} from '@/lib/utils/errors';
import { Generator, getGenerator } from '@/lib/ai';
import { runOnceMore } from '@/lib/ai/once-more';
import { isLifeSession } from '../life/deal.service';
import {
  turnIsUsable,
  turnPromptFor,
  type TurnOutput,
  type TurnVars,
} from '@/lib/ai/prompts/turn.prompt';
import { receivableSurfaceKinds } from '@/lib/surfaces/receivable';
import {
  beatEndsEpisode,
  beatsToEnding,
  cleanEpisodeHook,
  endingBounds,
  episodePlan,
  episodicStoryPhase,
  firstStoryGatesHold,
  mayEndEarly,
  storyPhase,
} from './story-phase';
import { blockOf, blocksIn, writtenFromBlocked } from './blocks';
import {
  consequencePrompt,
  duetConsequencePrompt,
  lifeConsequencePromptFor,
  type ConsequenceOutput,
  type ConsequencePlan,
  type ConsequenceVars,
  type LifeConsequenceOutput,
  type LifeYouConsequenceOutput,
} from '@/lib/ai/prompts/consequence.prompt';
import * as life from '../life/life.service';
import * as yourLife from '../life/your-life.service';
import * as lifePlay from '../life/play.service';
import * as canon from '../life/canon.service';
import type { ProposedCanon } from '@/lib/life/canon';
import * as crossings from '../duets/crossings.service';
import * as sessions from '../sessions/sessions.service';
import * as sessionReader from '../sessions/sessions.reader';
import * as timeline from '../timeline/timeline.service';
import * as timelineReader from '../timeline/timeline.reader';
import * as timelineWriter from '../timeline/timeline.writer';
import { TurnWithChoices } from '../sessions/sessions.types';
import { offered, typedRecipient } from '../sessions/typed-reply';
import { NewEvent } from '../timeline/timeline.types';
import { assembleSessionContext, assembleStorylineContext } from './context.reader';
import * as textingVoices from '../persons/texting-voices.service';
import type { StorylineContext } from './generation.types';
import { contextAsOf, scriptExhausted } from './playhead';
import { seenInBeat } from '@/lib/life/seen';
import * as sessionWriter from '../sessions/sessions.writer';
import { assertMayPlay } from '../sessions/energy.service';
import { track } from '@/lib/analytics/analytics';
import {
  ConflictError,
  GenerationInProgressError,
  GenerationUnusableError,
  StorylineNotReadyError,
} from '@/lib/utils/errors';
import { failureFields } from '@/lib/ai/failure';
import { TURN_DEADLINE_MS, withDeadline } from '@/lib/ai/deadline';
import {
  BANK_TYPE,
  BOARDING_PASS_TYPE,
  CALENDAR_INVITE_TYPE,
  DM_TYPE,
  EMAIL_TYPE,
  surfaceHistoryLine,
  surfacesFromModel,
  type NewTurnSurface,
  type SurfaceKind,
} from '@/lib/surfaces';
import { IMESSAGE_TYPE } from '@/lib/surfaces/imessage.surface';
import { beatDraft, isEmptyDraft, type BeatDraft } from './beat-draft';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import { withTicketPlans } from '@/lib/phone/soon/plans';
import {
  beatsSincePause,
  pauseFactsFor,
  pausedConversation,
  pausedTurnOrder,
  pausesAllowed,
  pausesArmProperty,
  phaseWhileReplyPending,
  replyBlocks,
  replyIsDue,
} from './pauses';
import {
  carriesMorningText,
  morningOnRequest,
  morningSenderFor,
  withUnanswered,
} from './morning-text';
import type { DeepPartial } from '@/lib/ai/prompt';
import * as storylineReader from '../storylines/storylines.reader';
import * as tab from '../phone/tab.service';
import { fitToBalance } from '@/lib/phone/tab/ledger';
import { actsFor } from '@/lib/phone/acts';
import { bankPayloadSchema } from '@/lib/surfaces/bank.surface';
import { storedTimeZone } from '../users/time-zone';
import { consequencePlanGate, recordConsequencePlans } from '@/lib/phone/soon/consequence';
import { seasonArc } from '@/lib/onboarding/premises';

/** Injected so a test can supply the fake without touching process env. */
/**
 * Injected so a test can supply the fake without touching process env, and so a
 * caller can impose a deadline.
 *
 * `signal` reaches `Generator.run`, which has always accepted one and which
 * nothing ever passed — leaving every generation bounded only by undici's 300s
 * headers timeout, a failure mode with no status code and three automatic
 * retries. See `src/lib/ai/deadline.ts`.
 */
export type GenerationDeps = {
  generator?: Generator;
  signal?: AbortSignal;
  /**
   * False for a client that cannot show an ending (the Mac app): the story is
   * kept open, however long it runs. See `clientShowsEndings`.
   */
  endings?: boolean;
  /**
   * True only for a client that can show a pause (`clientShowsPauses`: iOS
   * build 40 and later). Absent, a beat never pauses, so no caller has to
   * remember to opt out: the reply sweep, the next story's first beat and old
   * builds all leave it unset.
   */
  pauses?: boolean;
  /**
   * True only for a client that can show an email and a boarding pass
   * (`clientShowsMoreSurfaces`). With `MORE_SURFACES` covering the player, and
   * outside the first story and the next story's free first beat (which the
   * app lands on the phone), the beat may be either. Absent, it never is: the
   * reply sweep and every other caller leave it unset.
   */
  moreSurfaces?: boolean;
  /**
   * True only for a client that can show phone apps (`clientShowsPhoneApps`).
   * With `PHONE_APPS` covering the player too, and an account outside the
   * first story, the beat may be DMs. Absent, it never is (old builds leave it
   * unset), except for the reply sweep writing the reply to a paused beat of
   * DMs: that beat was written for an app that shows them, and is trusted.
   */
  phoneApps?: boolean;
  /**
   * When the player started waiting for this beat (`advanceSession` sets it),
   * so `beat_played` can say how long the wait was, not just the writing.
   */
  waitStartedAt?: number;
  /**
   * Streams the beat: called with each new draft (`BeatDraft`, finished pieces
   * only) while it's written. Without it the beat is written in one call.
   */
  onDraft?: (draft: BeatDraft) => void;
  /**
   * A beat already partly sent is being written again (it broke a rule only
   * the finished beat shows, or the provider failed mid-way): forget the
   * drafts so far.
   */
  onRestart?: () => void;
  /**
   * The reply sweep writing a reply that has come due: skips the "not yet"
   * refusal, which a request racing the clock could otherwise hit.
   */
  dueReply?: boolean;
  /**
   * With `dueReply`: the open beat (by id) the reply sweep sets aside for the
   * reply, the reader having been away from it (pauses.ts, `sweepAction`). It
   * is marked in the transaction that writes the reply, so a reply that fails
   * leaves it open, and it is left out of the reply's context.
   */
  setAside?: string;
  /**
   * Consequences only: their writes wait for this (the beat they were settled
   * alongside being written), so a settle that starts with a beat never
   * writes while the beat is being written.
   */
  writeAfter?: Promise<void>;
  /**
   * The beat's model call is about to be made: every refusal and early return
   * (an open turn, an ending, no battery, the guest wall, a reply not yet due)
   * is behind it. `advanceSession` starts a settle alongside here.
   */
  onGenerating?: () => void;
  /**
   * How the reader went on from an episode's break (`POST .../turn`'s `how`),
   * for `episode_started` only: the countdown ran out, or they tapped.
   */
  episodeStart?: 'countdown' | 'tap';
  /**
   * Keeps work alive past the response (the turn route passes Next's
   * `after`). `advanceSession` settles consequences on it; `generateTurn` gives
   * the cast texting profiles on it (`texting-voices.service.ts`). Without one
   * (tests, scripts, the sweeps), the profiles are left for a request that has
   * one, so nothing waits on them.
   */
  later?: (work: () => Promise<void>) => void;
};

/**
 * `advanceSession`'s own: where the newest choice's consequences are settled
 * once the beat is written. The turn route passes Next's `after`, so they are
 * worked out after the response and the player never waits for them. Without
 * one (tests, scripts) they are settled right after the beat, before returning.
 */
export type AdvanceDeps = GenerationDeps;

export type SettleAlongsideRollout = 'admins' | 'on' | 'off';

/**
 * Whether this player's owed consequences are settled alongside the next beat
 * rather than after it (`SETTLE_ALONGSIDE`). `isAdmin` is null when it isn't
 * known without a read (a beat already open): then only `on` covers them, so
 * deciding never costs the beat a query.
 */
export function settlesAlongside(
  isAdmin: boolean | null,
  rollout: SettleAlongsideRollout = env.SETTLE_ALONGSIDE
): boolean {
  if (rollout === 'off') return false;
  if (rollout === 'on') return true;
  return isAdmin === true;
}

/**
 * Presents the next beat of a session.
 *
 * Get-or-create on the open turn, and the check happens **before** the model
 * call rather than after: a session has at most one unanswered turn, so if one
 * is already open the right answer is to return it, and paying for a generation
 * first would be spending money to discard the result.
 *
 * Read, generate, write — with no transaction held across the model call. The
 * write is `openTurn`, which is itself a get-or-create, so two callers racing
 * past the first check still produce one turn.
 */
export async function generateTurn(
  userId: string,
  sessionId: string,
  deps: GenerationDeps = {}
): Promise<TurnWithChoices> {
  const waitFrom = Date.now();
  const session = await sessions.getSession(userId, sessionId);
  // Put away for the player's own story (the season swap): nothing is written
  // into it, before any model call. `openTurn` checks again under the lock.
  if (session.shelvedAt || session.droppedAt) throw new StoryNotCurrentError();

  // A finished story has nothing more to write. Its ending is free to read
  // again, like an open turn, and is what a retry of the last call gets.
  if (session.endedAt) return endingOf(sessionId);

  const open = await sessionReader.getOpenTurn(db, sessionId);
  // The beat set aside for a due reply is still open until the reply is saved.
  const settingAside = deps.dueReply && open && open.id === deps.setAside ? open : null;
  // Answered (or gone) since the sweep chose it: the reader's own request writes the reply.
  if (deps.setAside && !settingAside) throw new SetAsideLostError();
  if (open && !settingAside) return open;

  // A life (the life game) is never written as a story: its situations have
  // their own writer (`generateLifeTurn`), which checks the battery or a
  // guest's beat limit exactly as below. Handed over here, before anything of
  // a story's is read: no pause, no morning text, no episode, no story canon.
  if (await isLifeSession(sessionId)) return lifePlay.generateLifeTurn(userId, session, deps);

  // A morning text (morning-text.ts): due, or the reply sweep writing it, this
  // beat is it; not yet, the reader came back on their own, and it's dropped:
  // this beat is an ordinary one, and writing it clears the stamp. Never a
  // real pause's ways (`waitingOn`, the 409, the story held open).
  const morning = morningOnRequest({
    kind: session.replyDueKind,
    dueAt: session.replyDueAt,
    now: new Date(),
    dueReply: deps.dueReply === true,
  });
  const replyDueAt = morning === 'drop' ? null : session.replyDueAt;

  // Someone replies later and it isn't time yet: nothing to write, nothing spent.
  // The reply sweep writes it when it's due (`deps.dueReply`).
  if (!deps.dueReply) assertNoReplyPending({ replyDueAt });

  // Charged here and nowhere earlier, because here is where a model call becomes
  // necessary. A reader out of energy still gets the turn above for free — being
  // out of energy should not hide the decision already in front of them — and a
  // retry or a concurrent loser, both of which produce nothing, cost nothing.
  // A guest is checked against their beat limit instead; same placement, same
  // reasons.
  //
  // The first beat of a story begun from an ending is free — autoplay never
  // spends battery the reader didn't choose to spend — but it still waits for
  // battery like any other: the check above stands, only the count skips it.
  //
  // A morning text spends nothing and waits for no battery: the story texted
  // them, they didn't ask.
  const { guestBeat, isAdmin } = await assertMayPlay(userId, { spends: morning !== 'write' });

  // Life state read alongside the story's context, not after it: whose
  // standings are recorded in this story, when life state covers this player.
  // A failure is logged and read as none (`turnStandings`).
  const recorded = readRecordedStandings(userId, sessionId, session.storylineId, isAdmin);
  // "Your life": how the reader is lately, for players `LIFE_SCREEN` covers.
  // Read alongside too, and never throws (`youForBeat`).
  const youRead = yourLife.youForBeat(userId, sessionId, isAdmin);
  const [storyline, assembledContext, isNextStory] = await Promise.all([
    assembleStorylineContext(userId, session.storylineId),
    assembleSessionContext(userId, sessionId),
    sessionReader.isNextStorySession(db, sessionId),
  ]);
  // Someone in the cast has no texting profile yet (a story from before
  // profiles), or one from before the current rules: one is written after the
  // response, never before this beat, which goes without (or with the old
  // one). The next beat has it.
  const later = deps.later;
  if (later && textingVoices.textingVoicesOwed(storyline.characters)) {
    later(async () => {
      await textingVoices.ensureTextingVoices(userId, session.storylineId, {
        generator: deps.generator,
      });
    });
  }
  // The beat being set aside for the reply is out of the story told from
  // here: not in the model's context, nor counted toward the beat or episode.
  const sessionContext = settingAside
    ? {
        ...assembledContext,
        turns: assembledContext.turns.filter((t) => t.turnOrder !== settingAside.turnOrder),
      }
    : assembledContext;
  // So is the first beat of a shelved season taken up again (the season swap):
  // the next episode's first, or the reply it was owed, like a next story's.
  const resumedFree =
    session.resumedAt !== null &&
    !(await sessionReader.hasTurnSince(db, sessionId, session.resumedAt));
  const free =
    (isNextStory && sessionContext.turns.length === 0) || resumedFree || morning === 'write';

  const generator = deps.generator ?? getGenerator();
  // The cut happens here rather than inside the prompt's render, so that what
  // the generator is recorded as having been given and what it was actually
  // shown are the same thing. A render that quietly dropped beats would leave
  // the anti-leak test asserting against a context the model never saw.
  const visible = contextAsOf(storyline, session.playheadOrder);
  const beyondScript = scriptExhausted(storyline, session.playheadOrder);
  // The beat about to be written, counting a scripted first beat. The first
  // story ends on its target (5) and every other between 16 and 24 (`endingBounds`).
  const beat = sessionContext.turns.length + 1;
  const bounds = endingBounds(storyline.storyline);
  // A story told in episodes (story-phase.ts), as decided when it started:
  // where this beat is in its episode. Its story phase is open until the last
  // episode, whose window is the ending's.
  // The first story as a season (story-phase.ts): its episode 1 is pinned to
  // five beats, and its gates (`firstStoryGatesHold`) lift from episode 2.
  const firstSeason = session.episodic && storyline.storyline.openingId !== null;
  const episode =
    session.episodic && deps.endings !== false
      ? episodePlan(sessionContext.turns, { firstSeason })
      : null;
  const firstStoryGates = firstStoryGatesHold(storyline.storyline, episode?.number ?? null);
  // Its hand-written arc, from episode 2 on (premises.ts).
  const arc =
    firstSeason && episode && episode.number > 1
      ? seasonArc(storyline.storyline.premiseId ?? null)
      : null;
  // The episode as the writer is told it. A first season's episode 1 is the
  // short first story's five beats, and its beats before the fifth are
  // written exactly as they were (`turn.generate`, counting down with
  // `beatsToEnding`): the five beats won the 2026-11-27 length test. Only its
  // fifth is told the episode, to end it on a hook rather than end the story.
  const toldEpisode =
    episode && firstSeason && episode.number === 1 && episode.phase === 'open' ? null : episode;
  const storyPhaseNow =
    deps.endings === false
      ? 'open'
      : toldEpisode
        ? episodicStoryPhase(toldEpisode)
        : storyPhase(beat, bounds);
  // Who has blocked the reader in this playthrough, and on which beats
  // (blocks.ts): they send nothing more, and the story may end early.
  const blocks = blocksIn(sessionContext.turns, visible.characters);
  // The story goes on while someone hasn't replied (pauses.ts): is this beat
  // the reply (due, or brought forward at the story's last beat), or one
  // written during the wait? The story can't end while it's pending.
  const goesOn = env.PAUSE_STORY_GOES_ON;
  const replyPending = replyDueAt !== null;
  const replyNow =
    replyDueAt !== null &&
    (deps.dueReply === true ||
      morning === 'write' ||
      replyIsDue({ dueAt: replyDueAt, now: new Date(), phase: storyPhaseNow, goesOn }));
  // A morning text isn't a pause: the story may end on it as on any beat.
  const phase = phaseWhileReplyPending(storyPhaseNow, replyPending && morning !== 'write', goesOn);
  // Whether this beat may end with someone replying later (pauses.ts). Never
  // for a guest in practice: their story is the first one. A beat that may
  // end its episode never pauses, as one that may end the story doesn't, so a
  // break and a pause never fall on the same beat.
  const pausePhase = episode && !episode.last ? episode.phase : phase;
  const mayPause =
    deps.pauses === true &&
    pausesAllowed(
      // `beat` counts the story's beats as the episode logic does, set-aside ones not.
      await pauseFactsFor(
        userId,
        { firstStory: firstStoryGates },
        pausePhase,
        undefined,
        replyPending,
        beat
      )
    );
  // This beat is the reply someone owed (pauses.ts): it comes in the app the
  // paused conversation was in, from the same person. A paused beat of DMs
  // was written for an app that shows them; the reply sweep, with no request
  // of its own, trusts that (`phoneApps` below), while a request says for
  // itself. The other gates are checked again now (`receivableSurfaceKinds`),
  // and the reply falls back to texts when DMs no longer reach the reader.
  const quiet =
    replyPending && morning !== 'write' ? await pausedConversation(db, sessionId) : null;
  // A morning text is owed by whoever it's from (`morningSenderFor`): the
  // person the reader texted back, the one whose texts they left open (the
  // beat being set aside, still the latest until this is saved), or the
  // first texter. If that can't be read
  // the beat is still written, free, as an ordinary one.
  const morningFrom =
    morning === 'write'
      ? await morningSenderFor(
          db,
          sessionId,
          // Never from someone who blocked the reader (blocks.ts).
          {
            ...visible,
            characters: visible.characters.filter((c) => !blocks.characterIds.includes(c.id)),
          },
          session.storylineId
        ).catch((error) => {
          console.warn(
            JSON.stringify({ event: 'morning_sender_failed', sessionId, ...failureFields(error) })
          );
          return null;
        })
      : null;
  const owed = morning === 'write' ? (morningFrom?.conversation ?? null) : replyNow ? quiet : null;
  // Written during the wait: who hasn't replied, so the beat never has them
  // text or appear (only with the story going on; off, no beat is written then).
  const waitingOnId = replyPending && !replyNow ? (quiet?.characterId ?? null) : null;
  const phoneApps = deps.phoneApps ?? (owed?.channel === 'dms' ? true : undefined);
  // A story for two: something the other player did that this side's reader
  // would hear about opens this beat, as texts from their character. One per
  // beat, oldest first; never on an ending (crossings.service.ts).
  const duet = await crossings.duetSideOf(db, session.storylineId);
  // Never on a reply owed since a pause, which opens with the one who went
  // quiet: the crossing waits for the next beat.
  const pending =
    duet?.partnerCharacterId && duet.otherUserId && phase !== 'must_end' && !owed
      ? await crossings.nextCrossing(session.storylineId)
      : null;
  const partner = pending
    ? storyline.characters.find((c) => c.id === duet!.partnerCharacterId)
    : undefined;
  const crossing = pending && partner ? { pending, partner } : null;
  // Their character can text even before this side has met them on the page.
  const cast =
    crossing && !visible.characters.some((c) => c.id === crossing.partner.id)
      ? { ...visible, characters: [...visible.characters, crossing.partner] }
      : visible;
  // Where the people already on the page stand with the reader, when life
  // state covers them; otherwise, or if it can't be read, the usual prompt.
  const standings = turnStandings(await recorded, sessionId, cast, storyline);
  // Whether real people are in it (the voice's mess stays off them): the
  // other player in a story for two, everyone in a story from ChatGPT.
  const origin = await storylineReader.storyOrigin(session.storylineId);
  const realPeople: TurnVars['realPeople'] | null = duet
    ? 'duet'
    : origin === 'chatgpt'
      ? 'personal'
      : null;
  // The model names senders by the short handle it was shown (short-ids.ts).
  const sender = idResolver(cast.characters.map((c) => c.id));
  const you = await youRead;
  // A story whose central relationship is burned may end before its closing
  // window (story-phase.ts): never the first story, a story for two, a caller
  // that writes no endings, or while a reply is owed.
  const endsEarly =
    phase === 'open' &&
    deps.endings !== false &&
    !replyPending &&
    mayEndEarly({
      beat,
      blockedAt: blocks.beats,
      firstStory: storyline.storyline.openingId !== null,
      duet: duet !== null,
    });
  const usable = (output: TurnOutput) =>
    turnIsUsable(output, phase, endsEarly) &&
    !writtenFromBlocked(output, blocks.characterIds, sender);
  const vars = {
    storyline: cast,
    session: sessionContext,
    ...(standings ? { standings } : {}),
    ...(you ? { you } : {}),
    beyondScript,
    phase,
    beatsToEnding: deps.endings === false || toldEpisode ? null : beatsToEnding(beat, bounds),
    pausesAllowed: mayPause,
    ...(waitingOnId && cast.characters.some((c) => c.id === waitingOnId)
      ? { waitingOn: { characterId: waitingOnId } }
      : {}),
    ...(toldEpisode ? { episode: toldEpisode } : {}),
    ...(arc ? { seasonArc: arc } : {}),
    ...(realPeople ? { realPeople } : {}),
    ...(blocks.characterIds.length ? { blockedBy: blocks.characterIds } : {}),
    ...(endsEarly ? { mayEndEarly: true } : {}),
    ...(crossing
      ? {
          crossing: {
            partnerCharacterId: crossing.partner.id,
            title: crossing.pending.title,
            description: crossing.pending.description,
          },
        }
      : {}),
  };

  // One more try when the model breaks a rule the schema cannot express (an
  // ending too early, choices on an ending, no ending past the cap). A failed
  // generation costs the reader nothing, so the retry is ours to pay.
  const options = { signal: deps.signal, cacheKey: `turn:${sessionId}` };
  // Which surfaces this reader's app may be written, and so which writer: the
  // usual one, or one that also offers an email and a boarding pass.
  const surfaceKinds = receivableSurfaceKinds({
    isAdmin,
    moreSurfaces: deps.moreSurfaces,
    firstStory: firstStoryGates || guestBeat !== null,
    // The next story's free first beat lands on the phone in the app's
    // transition ("pick up your phone"), so it is never the laptop's.
    nextStoryOpening: free,
    phoneApps,
    isGuest: guestBeat !== null,
  });
  const reply =
    owed && cast.characters.some((c) => c.id === owed.characterId)
      ? {
          channel:
            owed.channel === 'dms' && surfaceKinds.includes(DM_TYPE)
              ? ('dms' as const)
              : ('texts' as const),
          fromCharacterId: owed.characterId,
          ...(settingAside
            ? { setAside: settingAside.headline?.trim() || settingAside.narrativeContent }
            : {}),
          ...(episode && episode.beat === 1 && episode.number > 1 ? { opensEpisode: true } : {}),
          ...(morningFrom ? { morning: morningFrom.source } : {}),
          // What went unanswered, repeated under the follow-up: its beat is set aside.
          ...(morningFrom?.unanswered?.length ? { unanswered: morningFrom.unanswered } : {}),
        }
      : null;
  // One writer built from what applies: the base, the episode rules when the
  // story is told in episodes, and those surfaces. Neither, and it is exactly
  // the usual writer; episodes alone, exactly the episodes writer.
  const spec = turnPromptFor({ episode: toldEpisode !== null, kinds: surfaceKinds });
  // tab (phone apps): the balance this beat is written against, told to the
  // model and held to when it's stored (`fitToBalance`). Read only when tab
  // is on offer, so every other beat costs nothing more.
  const tabBalance = surfaceKinds.includes(BANK_TYPE)
    ? await tab.tabBalanceCents(userId)
    : undefined;
  const replyVars = reply ? { ...vars, reply } : vars;
  const beatVars =
    tabBalance === undefined ? replyVars : { ...replyVars, tabBalanceCents: tabBalance };
  const fit = (written: NewTurnSurface[], ending: boolean) =>
    tabBalance === undefined
      ? { surfaces: written, fitted: false, dropped: [] }
      : fitToBalance(written, tabBalance, { ending });
  // Who a surface may come from. A crossing partner can text before this side
  // has met them, as the crossing's own texts; an email, and money in tab,
  // only ever come from someone met on the page.
  const castFor = (kind: SurfaceKind | null | undefined) =>
    kind === EMAIL_TYPE || kind === BANK_TYPE || kind === CALENDAR_INVITE_TYPE
      ? visible.characters
      : cast.characters;
  // A calendar invite's date is real: worked out from now, in the player's
  // time zone (soon, src/lib/phone/soon/dates.ts). Read only when an invite
  // is on offer.
  const clock = surfaceKinds.includes(CALENDAR_INVITE_TYPE)
    ? { now: new Date(), timeZone: await storedTimeZone(userId) }
    : undefined;
  let sent = '';
  let firstDraftAt: number | null = null;
  // The last draft each attempt sent, by attempt, and the attempt streamed
  // last: when the beat kept is an earlier attempt (a reply asked for again
  // and the second try rejected), the reader is shown its draft again, so the
  // drafts since the last `restart` always belong to the beat in `done`.
  const lastDraftOf = new WeakMap<object, BeatDraft>();
  let streamedLast: object | null = null;
  const restart = () => {
    if (sent) {
      sent = '';
      deps.onRestart?.();
    }
  };
  const write = async () => {
    restart();
    const onDraft = deps.onDraft;
    if (!onDraft) return generator.run(spec, beatVars, options);
    let last: BeatDraft | null = null;
    const result = await generator.stream(spec, beatVars, {
      ...options,
      onPartial: (partial) => {
        const draft = beatDraft(
          withSenders(partial, sender),
          castFor(partial.surfaceKind),
          (written) => fit(written, partial.isEnding === true).surfaces,
          clock
        );
        const key = JSON.stringify(draft);
        if (isEmptyDraft(draft) || key === sent) return;
        sent = key;
        last = draft;
        firstDraftAt ??= Date.now();
        onDraft(draft);
      },
    });
    if (last) lastDraftOf.set(result, last);
    streamedLast = result;
    return result;
  };
  /** Keeps an attempt that may not be the last one streamed: re-sends its draft if not. */
  const keep = <T extends object>(attempt: T): T => {
    if (!deps.onDraft || attempt === streamedLast) return attempt;
    restart();
    const draft = lastDraftOf.get(attempt);
    if (draft) {
      sent = JSON.stringify(draft);
      deps.onDraft(draft);
    }
    streamedLast = attempt;
    return attempt;
  };

  // Everything that could refuse or return early has: the model is asked now.
  deps.onGenerating?.();
  let kept = await runOnceMore(write, deps.signal);
  if (!usable(kept.value)) {
    kept = await write();
    if (!usable(kept.value)) {
      throw new GenerationUnusableError(
        'The model broke the story-length rules, or wrote someone who blocked the reader, twice'
      );
    }
  }
  // A reply owed since a pause comes from the one who went quiet, in the
  // conversation's app: asked once more if it isn't their messages at all,
  // and moved into that app if it's theirs in the other one.
  if (reply) {
    if (!isReplyFrom(kept.value, reply.fromCharacterId, sender)) {
      const again = await write();
      if (usable(again.value) && isReplyFrom(again.value, reply.fromCharacterId, sender)) {
        kept = again;
      }
    }
  }
  // Whichever attempt is kept, the reader's draft is its own (`keep`).
  const { meta } = keep(kept);
  let { value } = kept;
  if (reply) {
    value = inReplyApp(value, reply.channel);
    // A follow-up: what went unanswered is put under the new messages by the
    // server, verbatim, never left to the model (morning-text.ts).
    if (reply.unanswered?.length && value.notifications) {
      const from = reply.fromCharacterId;
      value = {
        ...value,
        notifications: withUnanswered(
          value.notifications,
          {
            handle: from,
            isSender: (handle) => (sender(handle) ?? handle) === from,
          },
          reply.unanswered
        ),
      };
    }
  }

  // Senders are checked against the same cut the model was shown, so a text can
  // only come from someone the reader has already met.
  // Money the reader pays is written no bigger than their balance, and a
  // request never on an ending (`fitToBalance`).
  const fitting = fit(
    surfacesFromModel(withSenders(value, sender), castFor(value.surfaceKind), clock),
    value.isEnding
  );
  const { fitted, dropped } = fitting;
  if (value.surfaceKind !== 'none' && fitting.surfaces.length === 0) {
    logDroppedSurface(sessionId, value.surfaceKind);
  }
  // A ticket in tab is linked to the plan in soon it's for, if the story
  // already has one (src/lib/phone/tab/tickets.ts). Read only for a ticket.
  const surfaces = surfaceKinds.includes(BANK_TYPE)
    ? await withTicketPlans(db, userId, sessionId, fitting.surfaces, new Date())
    : fitting.surfaces;
  // What each choice does in a phone app (tab, soon): kept only on a beat
  // whose request or invite was stored (`actsFor`). Phone apps only: the
  // same gate that offers them.
  const acts = surfaceKinds.includes(BANK_TYPE)
    ? actsFor(
        value.choices.map((c) => c.act),
        surfaces
      )
    : [];
  // Reached them only if the beat really opens with that character's texts
  // (or DMs); otherwise it waits for the next beat. Read from what is stored,
  // so a text the surface dropped (a DM keeps one sender; an email or a
  // boarding pass carries no texts) never marks it delivered.
  const crossingLanded = crossing !== null && carriesMessagesFrom(surfaces, crossing.partner.id);
  // The morning text landed as meant: its newest message is from its sender.
  const morningLanded =
    reply?.morning !== undefined && carriesMorningText(surfaces[0], reply.fromCharacterId);

  // Whether this beat ends its episode: the model's call inside the window, and
  // always on its last beat (story-phase.ts).
  const endsEpisode = episode
    ? beatEndsEpisode(episode, value.endsEpisode === true, value.isEnding)
    : false;
  // Whether someone blocks the reader in this beat, for the rest of the story
  // (blocks.ts): someone met, never the other player's character.
  const blockedBy = blockOf(value, visible.characters, sender, duet?.partnerCharacterId ?? null);

  // Set when this call wrote the turn; acted on once it's saved, since
  // `onCreated` runs inside the transaction that writes it.
  let wrote: { id: string; isEnding: boolean } | null = null;
  const turn = await sessions.openTurn(
    userId,
    sessionId,
    {
      headline: value.headline.trim() || null,
      narrativeContent: value.narrative,
      isEnding: value.isEnding,
      free,
      // The reply sweep's own beat: a pause's reply or a morning text.
      writtenBySweep: deps.dueReply === true,
      ...(episode
        ? {
            episode: episode.number,
            endsEpisode,
            episodeHook: endsEpisode ? cleanEpisodeHook(value.episodeHook) : null,
          }
        : {}),
      ...(blockedBy ? { blockedByCharacterId: blockedBy } : {}),
      // Ignored unless a pause was allowed: the model is told, but the server decides.
      replyLater:
        mayPause &&
        !value.isEnding &&
        value.replyLater !== 'none' &&
        // Someone who blocks the reader is not getting back to them.
        blockedBy === null &&
        // A pause waits on the texts or DMs just answered (its reply comes in
        // the same app): never on an email or a pass.
        value.surfaceKind !== EMAIL_TYPE &&
        value.surfaceKind !== BOARDING_PASS_TYPE &&
        // Nor on money in tab.
        value.surfaceKind !== BANK_TYPE &&
        // Nor on an invite: its answer is the choice, not a reply.
        value.surfaceKind !== CALENDAR_INVITE_TYPE
          ? value.replyLater
          : undefined,
      choices: value.choices.map((choice, i) => ({
        label: choice.label,
        // The schema says nullable because structured output has no absent; the
        // column wants undefined.
        description: choice.description ?? undefined,
        reply: choice.reply?.trim() || undefined,
        act: acts[i] ?? undefined,
      })),
      surfaces,
    },
    {
      // A beat written during the wait leaves the reply owed; any other clears it.
      keepsReplyDue: replyPending && !replyNow,
      ...(settingAside ? { setAside: settingAside.id } : {}),
      // Only when this call wrote the turn. Get-or-create returns a perfectly
      // good turn on the resumed branch and to a race loser, and counting those
      // would inflate every figure derived from beats played.
      onCreated: async (written) => {
        // How long this first story is written to be (story-phase.ts): 5, or 10 for
        // one written during the length test of 2026-11-25.
        const firstStory =
          storyline.storyline.openingId !== null
            ? { first_story_beats: storyline.storyline.targetBeats }
            : {};
        await track(userId, {
          name: 'beat_played',
          properties: {
            turn_order: written.turnOrder,
            // Types only. A surface payload holds notification text and the
            // names of real people, which is exactly what may never leave here.
            surfaces: surfaces.map((surface) => surface.type),
            // What the beat arrived on, or none: the measure of how much stories
            // use surfaces, recorded whatever MORE_SURFACES says.
            surface: (surfaces[0]?.type ?? 'none') as SurfaceKind,
            // What the writer chose, before the checks: a surface it wrote that
            // failed them plays as none, and this tells the two apart.
            surface_written: value.surfaceKind,
            // Whether an email and a boarding pass were on offer (MORE_SURFACES,
            // an app that shows them, not the first story).
            more_surfaces: surfaceKinds.includes(EMAIL_TYPE),
            // Whether DMs were on offer (PHONE_APPS, an app that shows them).
            phone_apps: surfaceKinds.includes(DM_TYPE),
            beyond_script: beyondScript,
            started_from_event: session.startedFromEventId !== null,
            generation_ms: meta.durationMs,
            wait_ms: Date.now() - (deps.waitStartedAt ?? waitFrom),
            ...(firstDraftAt !== null
              ? { first_part_ms: firstDraftAt - (deps.waitStartedAt ?? waitFrom) }
              : {}),
            origin,
            ...firstStory,
            ...(episode ? { episode: episode.number } : {}),
            ...(await pausesArmProperty(userId)),
            ...(replyPending && !replyNow ? { reply_pending: true } : {}),
          },
        });
        // The reply landed, with the story having gone on around the wait.
        // Only when the beat really is the morning text: its newest message
        // from the one it was meant to be from (the writer can miss).
        if (morning === 'write' && morningLanded) {
          await track(userId, {
            name: 'reply_landed',
            properties: {
              delay: 'tomorrow',
              beats_during_wait: 0,
              // The beat they left open, set aside for it (as for a pause's reply).
              set_aside: settingAside !== null,
              source: 'morning',
            },
          });
        } else if (morning !== 'write' && replyNow && goesOn === 'on') {
          const pausedOrder = await pausedTurnOrder(db, sessionId);
          await track(userId, {
            name: 'reply_landed',
            properties: {
              delay: (session.replyDueKind ?? 'soon') as 'soon' | 'tonight' | 'tomorrow',
              beats_during_wait: beatsSincePause(sessionContext.turns, pausedOrder),
              set_aside: settingAside !== null,
            },
          });
        }
        // Episodes (story-phase.ts): the reader went on from a break, and an
        // episode ended (the last one with the story). Not for a beat taking
        // a set-aside beat's place: that beat started the episode, and was
        // recorded then.
        if (episode && episode.number > 1 && episode.beat === 1 && !settingAside) {
          await track(userId, {
            name: 'episode_started',
            properties: {
              episode: episode.number,
              // Opened by a morning text the reply sweep wrote, not by a tap.
              how: deps.episodeStart ?? (morning === 'write' ? 'morning_text' : 'tap'),
              origin,
              ...(firstSeason ? { first_season: true } : {}),
            },
          });
        }
        if (episode && (written.endsEpisode || (written.isEnding && episode.last))) {
          await track(userId, {
            name: 'episode_ended',
            properties: {
              episode: episode.number,
              of: episode.of,
              beats: episode.beat,
              origin,
              ...(firstSeason ? { first_season: true } : {}),
            },
          });
        }
        // tab: what kind of money moved, and whether the balance changed what
        // was written. Kinds and flags only: never an amount, a note or a name.
        for (const surface of surfaces) {
          if (surface.type !== BANK_TYPE) continue;
          const bank = bankPayloadSchema.safeParse(surface.payload);
          if (!bank.success) continue;
          await track(userId, {
            name: 'tab_transaction_written',
            properties: {
              kind: bank.data.kind,
              fitted,
              acts: acts.filter((a) => a !== null).length,
            },
          });
        }
        // Money the balance (or an ending) left out entirely: still counted,
        // so `fitted` measures running out.
        for (const kind of dropped) {
          await track(userId, {
            name: 'tab_transaction_written',
            properties: { kind, fitted: true, acts: 0 },
          });
        }
        // The onboarding funnel's own count, beside the general one: which of a
        // guest's three beats this was. Beat 1 is scripted and reported when the
        // story is written.
        if (guestBeat !== null) {
          await track(userId, { name: 'guest_beat_played', properties: { n: guestBeat } });
        }
        wrote = { id: written.id, isEnding: written.isEnding };
        // An ending in the open phase is an early one (`endsEarly`), the only
        // kind `usable` lets through.
        if (written.isEnding && (phase !== 'open' || endsEarly)) {
          await track(userId, {
            name: 'story_ended',
            properties: {
              turns: written.turnOrder,
              phase: phase === 'open' ? 'early' : phase,
              origin,
              ...firstStory,
              ...(firstSeason ? { first_season: true } : {}),
            },
          });
        }
      },
    }
  );
  // A race lost: another request saved its beat first, and that's the one
  // returned. What this call streamed was never kept, so the reader is told to
  // drop it; `done` brings the other beat.
  if (wrote === null) restart();
  if (wrote !== null) {
    const written: { id: string; isEnding: boolean } = wrote;
    if (crossing && crossingLanded) {
      await crossings.markDelivered(userId, crossing.pending.id, written.id);
    }
    // This side has ended: nothing more crosses to it.
    if (written.isEnding && duet) await crossings.dropCrossingsTo(session.storylineId);
  }
  return turn;
}

async function endingOf(sessionId: string): Promise<TurnWithChoices> {
  const ending = await sessionReader.getEndingTurn(db, sessionId);
  // `ended_at` and the ending are written in one transaction.
  if (!ending) throw new NotFoundError('Ending', sessionId);
  return ending;
}

/**
 * Records the reader's decision.
 *
 * Deliberately just the write. This is the half the user is waiting on, and it
 * must not be behind a model call: if generation failed afterwards, their answer
 * would be lost with it. `generateConsequences` is the other half and runs
 * separately, which also means a failure between the two is a resumable state
 * rather than corruption — the turn is answered and simply has no consequences
 * yet, which is a queryable condition.
 */
export async function commitChoice(
  userId: string,
  turnId: string,
  choiceId: string
): Promise<TurnWithChoices> {
  return sessions.answerTurn(userId, turnId, choiceId);
}

export type Consequences = {
  events: number;
  contextEntries: number;
  relationshipStates: number;
  /** Another request is working them out right now, so this one did nothing. */
  busy?: boolean;
};

/**
 * Works out what a decision changed, and writes it to canon.
 *
 * Idempotent through `events.triggeredByTurnId`, which is the lineage column
 * rather than a bookkeeping table invented for the purpose: if a beat already
 * points at this turn, the work is done and a retry neither pays for a second
 * generation nor appends a duplicate.
 *
 * Everything the model returns commits in one transaction. Half-written
 * consequences — a beat with no relationship state, or backstory attached to a
 * beat that never landed — would read as perfectly valid rows.
 */
export async function generateConsequences(
  userId: string,
  turnId: string,
  deps: GenerationDeps = {}
): Promise<Consequences> {
  try {
    return await workOutConsequences(userId, turnId, deps);
  } catch (error) {
    // Given up at once, so the next attempt needn't wait out the lease.
    await sessionWriter.releaseConsequenceLease(db, turnId);
    throw error;
  }
}

async function workOutConsequences(
  userId: string,
  turnId: string,
  deps: GenerationDeps
): Promise<Consequences> {
  const empty: Consequences = { events: 0, contextEntries: 0, relationshipStates: 0 };

  const turn = await sessionReader.getTurn(db, turnId);
  if (!turn) throw new NotFoundError('Turn', turnId);

  // Ownership, before anything is spent. getSession is scoped to the user.
  const session = await sessions.getSession(userId, turn.sessionId);

  if (!turn.selectedChoiceId) {
    throw new ValidationError('This turn has not been answered yet');
  }
  // Cheap pre-check, so a retry of an already-resolved turn costs one SELECT
  // rather than a model call. It is not the guard — the claim inside the
  // transaction is, because this read and that write are seconds apart.
  if (await sessionReader.turnHasResolvedConsequences(db, turnId)) return empty;

  // Counted and leased here, before the work, on `db` rather than in a
  // transaction (a count inside it would roll back with the failure it counts).
  // Placed above context assembly as well as the model call, because both are
  // pure functions of stored state and both can fail the same way every time.
  // Held by another request: it's being worked out now, and paying for it
  // twice would buy nothing.
  // In a life (the life game) an abandoned outcome is final: the next beat was
  // written without it, so there is no further attempt, whoever asks (a
  // retried answer included). A story's is left as it was: a late result there
  // is kept, and clears the abandonment (`claimConsequences`).
  const inLife = await isLifeSession(turn.sessionId);
  if (inLife && (await sessionReader.turnHasAbandonedConsequences(db, turnId))) return empty;

  const lease = await sessionWriter.startConsequenceAttempt(db, turnId);
  if (!lease) return { ...empty, busy: true };

  // A life's choice: what it came to is the life's own step, under the same
  // lease and claim. No timeline beats, no story canon.
  if (inLife) {
    try {
      await lifePlay.workOutLifeConsequences(userId, turn, deps);
    } catch (error) {
      // The check on what was written couldn't run. That is not the outcome
      // failing: the attempt is taken back (this one's own lease only), and
      // the caller is told to come back, as for a beat.
      if (error instanceof lifePlay.LifeCheckUnavailableError) {
        await sessionWriter.takeBackConsequenceAttempt(db, turnId, lease);
      }
      throw error;
    }
    return empty;
  }

  // Deliberately the WHOLE timeline, unlike generateTurn. This stage is
  // reasoning about what a decision changed, which needs the story entire; and
  // narrowing it here would also shrink what `recordRelationshipState` can
  // legally attach to. Do not wrap this in contextAsOf.
  const storyline = await assembleStorylineContext(userId, session.storylineId);

  const chosen = turn.choices.find((choice) => choice.id === turn.selectedChoiceId);
  if (!chosen) throw new ValidationError('The recorded choice is not one this turn offered');

  // One side of a story for two: each beat also says whether the other
  // player's character would know it (crossings.service.ts). Every other story
  // gets exactly the usual prompt.
  const duet = await crossings.duetSideOf(db, session.storylineId);
  const partnerCharacterId = duet?.otherUserId ? (duet.partnerCharacterId ?? undefined) : undefined;

  // Life state (life.service.ts): shown to the model and recorded only for
  // players `LIFE_STATE` covers. Reading it can't fail the decision: without
  // it, the decision gets exactly the prompt it had before life state existed.
  // "Your life": the reader's own scales ride along with the standings, in
  // the same call, for players `LIFE_SCREEN` covers. Read alongside them, so
  // the settle reaches its model call no later; never throws.
  // soon (phone apps): whether this decision may make plans for the
  // calendar, read alongside too; never throws.
  const [standings, youRead, planGate] = await Promise.all([
    lifeStandings(userId, storyline),
    yourLife.youForConsequence(userId),
    // Never on a beat with an invite: its answer is the plan (the choice's
    // act), and asking again would put it on the calendar twice.
    turn.surfaces.some((surface) => surface.type === CALENDAR_INVITE_TYPE)
      ? Promise.resolve(null)
      : consequencePlanGate(userId, storyline, turn.episode ?? null),
  ]);
  const you = standings ? youRead : undefined;

  const generator = deps.generator ?? getGenerator();
  const vars: ConsequenceVars = {
    storyline,
    playheadOrder: session.playheadOrder,
    ...(partnerCharacterId ? { partnerCharacterId } : {}),
    decision: {
      headline: turn.headline,
      narrativeContent: turn.narrativeContent,
      surfaceLines: turn.surfaces.map(surfaceHistoryLine),
      chosenLabel: chosen.label,
      chosenDescription: chosen.description,
      // What was offered and not taken: never the reader's own reply.
      rejectedLabels: offered(turn.choices)
        .filter((c) => c.id !== chosen.id)
        .map((c) => c.label),
      // Only for a reply the reader typed, so every other decision's prompt is unchanged.
      ...(chosen.typed && chosen.reply
        ? { typed: { words: chosen.reply, to: typedRecipient(turn.surfaces) } }
        : {}),
    },
  };
  const options = { signal: deps.signal, cacheKey: `consequence:${session.id}` };
  const usual = () =>
    runOnceMore(
      () =>
        generator.run<ConsequenceVars, ConsequenceOutput>(
          partnerCharacterId ? duetConsequencePrompt : consequencePrompt,
          vars,
          options
        ),
      deps.signal
    );

  // With life state, one try at the life prompt; if it fails for any reason
  // but the reader leaving, the decision falls back to exactly the usual
  // prompt (and records no standing), so life state can't cost a story its
  // consequences.
  let value: ConsequenceOutput | LifeConsequenceOutput | LifeYouConsequenceOutput;
  if (standings) {
    try {
      // One life prompt, by its parts: a story for two, "your life", and
      // plans (soon). Without plans it is exactly the life prompt it was.
      ({ value } = await generator.run<
        ConsequenceVars,
        LifeConsequenceOutput & Partial<LifeYouConsequenceOutput> & { plans?: ConsequencePlan[] }
      >(
        lifeConsequencePromptFor({
          duet: partnerCharacterId !== undefined,
          you: you !== undefined,
          plans: planGate !== null,
        }),
        { ...vars, standings, ...(you ? { you } : {}) },
        options
      ));
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      life.logLifeStateFailure(turnId, error);
      ({ value } = await usual());
    }
  } else {
    ({ value } = await usual());
  }

  // Consequences land where the reader is, not where a model guesses. Asked for
  // a position, it used to pick one well behind the narration — anchoring at
  // 1500-3500 in a session that had reached 6000 — which files the result of a
  // decision above or below the only place the reader can see it.
  const anchor = session.playheadOrder;

  // The model names people and relationships by the short handles it was shown
  // (short-ids.ts); anything it names that is not in the story resolves to
  // nothing and is dropped.
  const character = idResolver(storyline.characters.map((c) => c.id));
  const relationship = idResolver(storyline.relationships.map((r) => r.id));

  const events: NewEvent[] = value.events.map((event) => ({
    origin: 'conversation_generated',
    triggeredByTurnId: turnId,
    title: event.title,
    description: event.description,
    stakes: event.stakes ?? undefined,
    // Silently dropped rather than rejected: a hallucinated id should not throw
    // away a whole beat, and the timeline service would refuse the write anyway.
    participantCharacterIds: [
      ...new Set(event.participantCharacterIds.flatMap((id) => character(id) ?? [])),
    ],
    // Same treatment for the same reason. Recorded for measurement only — no
    // prompt reads it, because feeding it back would turn "who acts" into a
    // rota, which is the formula this exists to escape.
    actorCharacterId: character(event.actorCharacterId),
  }));

  // Settled alongside a beat: the model call ran with it; the timeline writes
  // wait until it is written (`advanceSession`). The lease (90 s) covers the
  // wait: the beat is capped at 60 s, and this settle started within it.
  await deps.writeAfter;

  let claimed = false;
  const settled = await db.transaction(async (tx) => {
    // The session's lock before anything else, as answering takes it first too:
    // settled after the beat, this can run while the reader answers the next
    // one, and both write the playhead. See `lockSession`.
    await sessionWriter.lockSession(tx, session.id);
    // The real guard. A generation that ran while another caller was already
    // committing must write nothing at all — a second set of beats for one
    // decision is worse than a wasted call.
    if (!(await sessionWriter.claimConsequences(tx, turnId))) return empty;
    claimed = true;

    const written = await insertAtOrAfter(tx, session.storylineId, anchor, events);

    for (const entry of value.contextEntries) {
      await timelineWriter.insertContextEntry(tx, session.storylineId, {
        source: 'conversation_generated',
        triggeredByTurnId: turnId,
        content: entry.content,
        characterId: character(entry.characterId),
      });
    }

    // A relationship state has to attach to an event, since it records what that
    // beat changed. With no new beat there is nothing to attach to, and a state
    // floating free of a cause is exactly what the schema refuses to express.
    const anchorEvent = written[0];
    let states = 0;
    if (anchorEvent) {
      for (const state of value.relationshipStates) {
        const relationshipId = relationship(state.relationshipId);
        if (!relationshipId) continue;
        await timeline.recordRelationshipState(
          {
            relationshipId,
            eventId: anchorEvent.id,
            dynamic: {
              closeness: state.closeness ?? undefined,
              tension: state.tension ?? undefined,
              powerBalance: state.powerBalance ?? undefined,
            },
          },
          tx
        );
        states += 1;
      }
    }

    // What the other player's character would know crosses to their side.
    if (duet && partnerCharacterId) {
      const crossed = value.events.filter(
        (event) => 'partnerKnows' in event && event.partnerKnows === true
      );
      await crossings.queueCrossings(
        tx,
        duet,
        crossed.map((event) => ({ title: event.title, description: event.description })),
        // No reply the reader typed in this story ever crosses, even quoted
        // by the model, this decision's or an earlier one's.
        { typed: await sessionReader.typedRepliesOfSession(tx, session.id) }
      );
    }

    // The reader has to be able to see what their own choice caused, so the
    // playhead covers it. A raise, not a set: this function is safe to retry.
    const reached = written.at(-1)?.narrativeOrder;
    if (reached !== undefined) {
      await sessionWriter.raisePlayheadTo(tx, session.id, reached);
    }

    return {
      events: written.length,
      contextEntries: value.contextEntries.length,
      relationshipStates: states,
    };
  });

  // After the story's own consequences have committed, and only by the caller
  // that won the claim, so a retry never records a decision twice. Its own
  // transaction: a failure here is logged and dropped, never the story's.
  // Everyone in the beat was seen (drift starts again from now), even when
  // the life prompt failed and nothing else is recorded.
  if (standings && claimed) {
    try {
      await life.recordStandings({
        userId,
        storylineId: session.storylineId,
        turnId,
        shown: standings,
        proposed:
          'standing' in value
            ? value.standing.flatMap((update) => {
                const characterId = character(update.characterId);
                return characterId ? [{ ...update, characterId }] : [];
              })
            : [],
        seen: seenInBeat({
          characters: storyline.characters,
          timeline: storyline.timeline,
          playheadOrder: session.playheadOrder,
          writtenParticipantIds: events.flatMap((event) => event.participantCharacterIds ?? []),
          surfaces: turn.surfaces,
        }),
      });
    } catch (error) {
      life.logLifeStateFailure(turnId, error);
    }
  }

  // The reader's canon (what this story established about "you"), the same
  // way: after the story's consequences, by the claim's winner, in its own
  // transaction; a failure is logged and dropped, never the story's. Every
  // consequence prompt asks for it, plain or life, so every player has one.
  if (claimed && value.aboutReader) {
    try {
      await canon.recordCanon({
        userId,
        proposed: proposedCanon(value.aboutReader, storyline, character),
        storylineId: session.storylineId,
        castPersonIds: storyline.characters.filter((c) => !c.isSelf).map((c) => c.personId),
      });
    } catch (error) {
      canon.logCanonFailure('consequence', error, { turnId });
    }
  }

  // soon's plans, the same way: after the story's consequences, by the
  // claim's winner, in a transaction of their own; never throws.
  if (planGate && claimed && 'plans' in value && Array.isArray(value.plans)) {
    await recordConsequencePlans({
      userId,
      storylineId: session.storylineId,
      sessionId: session.id,
      turnId,
      storyline,
      playheadOrder: session.playheadOrder,
      answeredAt: turn.respondedAt ?? new Date(),
      gate: planGate,
      written: value.plans,
      character,
    });
  }

  // The reader's own scales, the same way: after the story's consequences,
  // by the claim's winner, in a transaction of their own.
  if (you && claimed && 'moodStep' in value) {
    const steps = value as LifeYouConsequenceOutput;
    try {
      await yourLife.recordLifeStats({
        userId,
        storylineId: session.storylineId,
        sessionId: session.id,
        turnId,
        moodStep: steps.moodStep,
        socialStep: steps.socialStep,
      });
    } catch (error) {
      yourLife.logYourLifeFailure('consequence', error, { turnId });
    }
  }

  return settled;
}

/**
 * What the consequence step said about the reader, its people resolved from
 * the handles it used to the persons behind them: anyone not in the cast, or
 * the reader themselves, is dropped.
 */
function proposedCanon(
  about: ConsequenceOutput['aboutReader'],
  storyline: StorylineContext,
  character: (id: string | null | undefined) => string | undefined
): ProposedCanon {
  const person = (id: string | null | undefined) => {
    const found = storyline.characters.find((c) => c.id === character(id));
    return found && !found.isSelf ? found.personId : null;
  };
  return {
    source: about.source,
    relationship: about.relationship,
    partnerPersonId: person(about.partnerCharacterId),
    home: about.home,
    schoolOrWork: about.schoolOrWork,
    household: about.household.flatMap((member) => {
      const personId = person(member.characterId);
      return personId ? [{ personId, role: member.role }] : [];
    }),
  };
}

/**
 * The standings recorded in this story, read when life state covers the
 * player; null when it doesn't or the read failed (logged). Never throws, so
 * it can run alongside the story's context and be awaited later.
 */
async function readRecordedStandings(
  userId: string,
  sessionId: string,
  storylineId: string,
  isAdmin: boolean
): Promise<Map<string, life.RecordedStanding> | null> {
  try {
    if (!life.lifeStateCovers(isAdmin)) return null;
    return await life.recordedStandingsIn(userId, storylineId);
  } catch (error) {
    life.logLifeStateReadFailure(sessionId, error);
    return null;
  }
}

/**
 * The standings shown to the beat writer: people on the page (`cast`) whom
 * the reader has already affected, without anything naming someone they
 * haven't met (`standingsForBeat`). Undefined when there are none, life state
 * is off for this player, or it couldn't be read: never a reason not to write
 * the beat.
 */
function turnStandings(
  recorded: Map<string, life.RecordedStanding> | null,
  sessionId: string,
  cast: StorylineContext,
  storyline: StorylineContext
): life.StandingView[] | undefined {
  if (!recorded || recorded.size === 0) return undefined;
  try {
    const shown = life.standingsForBeat(recorded, cast.characters, storyline.characters);
    return shown.length > 0 ? shown : undefined;
  } catch (error) {
    life.logLifeStateReadFailure(sessionId, error);
    return undefined;
  }
}

/** The standings shown to the consequence step, or undefined when life state is off for this player or can't be read. */
async function lifeStandings(
  userId: string,
  storyline: StorylineContext
): Promise<life.StandingView[] | undefined> {
  try {
    if (!(await life.recordsLifeState(userId))) return undefined;
    const standings = await life.standingsFor(userId, storyline);
    // Nobody but the reader in the story: nothing to record, so the usual prompt.
    return standings.length > 0 ? standings : undefined;
  } catch (error) {
    life.logLifeStateFailure('read', error);
    return undefined;
  }
}

/**
 * Inserts after `anchor`, falling back to the end of the timeline.
 *
 * `gapOrderAfter` midpoints into the space above the anchor and gives up when
 * two beats are already adjacent, which `insertEventsAfterIn` reports as a
 * ConflictError. That is the right answer for a caller that must land in a
 * specific place, and the wrong one here: losing a reader's consequence because
 * one region of the timeline is crowded trades a real beat for a tidy invariant.
 *
 * Appending instead puts it slightly later than the decision strictly warrants,
 * which is a far smaller lie than dropping it.
 */
async function insertAtOrAfter(
  tx: Parameters<typeof timeline.insertEventsAfterIn>[0],
  storylineId: string,
  anchor: number,
  events: NewEvent[]
) {
  try {
    return await timeline.insertEventsAfterIn(tx, storylineId, anchor, events);
  } catch (error) {
    if (!(error instanceof ConflictError)) throw error;
    const last = await timelineReader.nextNarrativeOrder(tx, storylineId);
    return timeline.insertEventsAfterIn(tx, storylineId, last, events);
  }
}

/**
 * Brings a session to a playable state and returns what to show.
 *
 * The whole client-facing loop is this one operation, and that is the point.
 * Consequences must be written before the next turn is generated — the turn
 * prompt reads the canon they write — and publishing that as three ordered calls
 * would make correctness depend on a shipped binary doing three things in the
 * right order. A client that skipped the middle one, through a bug, an old build
 * or a crash, would generate every later turn against stale canon: no error
 * anywhere, just quality quietly decaying.
 *
 * Defined convergently rather than as a sequence, so the same call is the loop,
 * the resume and the retry. Whatever is owed gets settled, then a turn is
 * produced. Calling it twice is safe: `generateConsequences` is claimed
 * transactionally and `generateTurn` is get-or-create behind the one-open-turn
 * index, so a second call finds the work done and costs a SELECT.
 *
 * Failing the whole thing when a consequence fails is deliberate. Skipping ahead
 * would produce a turn built on canon that is missing the reader's last decision
 * — a regression with nothing to report it.
 */
/**
 * How many times one turn's consequences may be attempted before we give up.
 *
 * Above the client's own retry policy, which is three with jittered backoff and
 * then a button. A provider blip that outlasts that burst should not cost the
 * story a beat, so the budget leaves room for the reader to press the button
 * twice more before anything is abandoned.
 *
 * Every failure counts, including our own 60s deadline. Exempting timeouts would
 * mean a storyline whose context reliably outruns the deadline still wedges
 * forever, which is the bug rather than a refinement of it. The price is a
 * reader who backgrounds the app mid-generation five times on the same turn and
 * loses one beat of canon — worth it against a session that can never move
 * again.
 */
export const CONSEQUENCE_ATTEMPT_BUDGET = 5;

export async function advanceSession(
  userId: string,
  sessionId: string,
  deps: AdvanceDeps = {}
): Promise<TurnWithChoices> {
  const waitStartedAt = Date.now();
  const session = await sessions.getSession(userId, sessionId);
  // Put away for the player's own story (the season swap): nothing is written
  // into it, before any model call. `openTurn` checks again under the lock.
  if (session.shelvedAt || session.droppedAt) throw new StoryNotCurrentError();

  // Nothing is owed and nothing is written after the ending, so this is free.
  if (session.endedAt) return endingOf(sessionId);

  // Re-checked here, not just at startSession: a storyline can fail after a
  // session has begun, and nothing would otherwise notice.
  const storyline = await storylineReader.getStoryline(userId, session.storylineId);
  if (!storyline) throw new NotFoundError('Storyline', session.storylineId);
  if (storyline.status !== 'ready') throw new StorylineNotReadyError(storyline.status);

  // Asked before anything is spent, and only when a new turn is actually
  // needed. `generateTurn` checks again and is the authority; this only moves
  // the refusal in front of the spend.
  //
  // Consequences themselves are free. They are owed work from a turn already
  // paid for, so one point buys "the next beat, and what the last choice
  // changed" — charging again would bill a reader twice for one beat because
  // their first attempt failed.
  //
  // For a guest the same placement holds the beat limit: past it, the answer is
  // SIGNUP_REQUIRED before anything is settled — the last beat's consequences
  // are written when the account plays on, not paid for on a guest's behalf now.
  let isAdmin: boolean | null = null;
  const openNow = await sessionReader.getOpenTurn(db, sessionId);
  // A life (the life game) settles what the last choice came to before its
  // next situation is written, never after or alongside (`advanceLife`).
  if (await isLifeSession(sessionId)) {
    return advanceLife(userId, sessionId, openNow, deps, waitStartedAt);
  }
  if (!openNow || (deps.dueReply && openNow.id === deps.setAside)) {
    // A morning text not yet due is dropped by the beat; one due is free (morning-text.ts).
    const morning = morningOnRequest({
      kind: session.replyDueKind,
      dueAt: session.replyDueAt,
      now: new Date(),
      dueReply: deps.dueReply === true,
    });
    if (!deps.dueReply && morning === 'none') assertNoReplyPending(session);
    ({ isAdmin } = await assertMayPlay(userId, { spends: morning !== 'write' }));
  }

  // What a choice changed is never worked out while the reader waits for it:
  // after the beat, or alongside it (`SETTLE_ALONGSIDE`). The beat is written
  // from the playthrough, which already holds every choice, so canon only
  // trails it. Oldest first, as each one's beats are
  // canon for the next. A reader who answers before the last settle finishes
  // finds it still owed; the lease makes this request skip what that one is
  // still doing rather than pay for it again.
  const owed = await sessionReader.findTurnsOwedConsequences(db, sessionId);

  // Its own deadline and no caller's signal: the request it rode in on may
  // have been answered. It stops at the first turn that fails or that another
  // request holds, as a later one can't be settled before it; the next call
  // picks up from there. A failure counts against the budget and is logged,
  // and never reaches the beat. `writeAfter`: its writes wait for this.
  const settle = (writeAfter?: Promise<void>) => async () => {
    for (const owedTurn of owed) {
      const settled = await withDeadline(
        (signal) =>
          settleConsequences(userId, owedTurn.id, {
            generator: deps.generator,
            signal,
            writeAfter,
          }),
        TURN_DEADLINE_MS
      ).catch((error) => {
        logLaterFailure(owedTurn.id, error);
        return false;
      });
      if (!settled) return;
    }
  };

  // Alongside the beat (`SETTLE_ALONGSIDE`): the settle starts once the beat's
  // model call is being made (`onGenerating`), so its reads overlap only the
  // model's wait, never the beat's own reads, and every refusal has already
  // happened. Its timeline writes wait until the beat is written
  // (`writeAfter`), so the beat reads, locks and writes exactly what it did
  // with the settle after it, and never waits on it. `later` keeps it alive
  // past the response. A beat returned without a model call (one already
  // open, an ending) settles after it, as before.
  if (owed.length && settlesAlongside(isAdmin)) {
    let beatDone!: () => void;
    const beatWritten = new Promise<void>((resolve) => (beatDone = resolve));
    let settling: Promise<void> | null = null;
    const startSettling = () => {
      if (settling) return;
      settling = settle(beatWritten)();
      const running = settling;
      if (deps.later) deps.later(() => running);
    };
    let turn: TurnWithChoices;
    try {
      turn = await generateTurn(userId, sessionId, {
        ...deps,
        waitStartedAt,
        onGenerating: startSettling,
      });
    } finally {
      // Written or failed after the model was asked: the settle may write now.
      // A beat that failed there leaves its choice settled, as the next call
      // would have. Refused before it: nothing was started.
      beatDone();
      if (settling && !deps.later) await settling;
    }
    if (!settling) {
      const work = settle();
      if (deps.later) deps.later(work);
      else await work();
    }
    return turn;
  }

  const turn = await generateTurn(userId, sessionId, { ...deps, waitStartedAt });

  if (owed.length) {
    const work = settle();
    if (deps.later) deps.later(work);
    else await work();
  }

  return turn;
}

/**
 * Settles one turn's consequences within the attempt budget. False when another
 * request is working them out right now.
 *
 * Throws while there is budget left: building on canon missing a decision is a
 * silent quality regression, and most failures are transient. Once the budget
 * is gone the turn is stamped abandoned and this returns, so the call that
 * exhausts it is the one that gets a turn back rather than a fifth identical
 * error.
 */
export async function settleConsequences(
  userId: string,
  turnId: string,
  deps: GenerationDeps = {}
): Promise<boolean> {
  try {
    return !(await generateConsequences(userId, turnId, deps)).busy;
  } catch (error) {
    if ((await sessionReader.consequenceAttempts(db, turnId)) < CONSEQUENCE_ATTEMPT_BUDGET) {
      throw error;
    }
    await sessionWriter.abandonConsequences(db, turnId);
    return true;
  }
}

/**
 * A surface the writer chose whose fields failed their checks, so the beat
 * plays as none. The session and the kind only, never a word of the story.
 */
function logDroppedSurface(sessionId: string, kind: SurfaceKind): void {
  console.warn(JSON.stringify({ event: 'beat_surface_dropped', sessionId, kind }));
}

/** Ids and codes only: the error can echo the prompt, which holds the story. */
function logLaterFailure(turnId: string, error: unknown): void {
  console.warn(
    JSON.stringify({
      event: 'consequences_later_failed',
      turnId,
      as: (error as { code?: string })?.code ?? 'unknown',
    })
  );
}

/** A turn's texts with each sender's handle read back as their character id. */
function withSenders<T extends DeepPartial<TurnOutput> | TurnOutput>(
  output: T,
  sender: (handle: string | null | undefined) => string | undefined
): T {
  const resolved = { ...output };
  if (output.notifications) {
    resolved.notifications = output.notifications.map((n) =>
      n?.senderCharacterId ? { ...n, senderCharacterId: sender(n.senderCharacterId) ?? '' } : n
    );
  }
  // Kept as written when it names no one: an id nobody has, so the email is
  // dropped rather than read as being from a place.
  if (output.emailFromCharacterId) {
    resolved.emailFromCharacterId =
      sender(output.emailFromCharacterId) ?? output.emailFromCharacterId;
  }
  // Likewise who money in tab is with: someone unknown drops the surface.
  if (output.bankCharacterId) {
    resolved.bankCharacterId = sender(output.bankCharacterId) ?? output.bankCharacterId;
  }
  // An invite's host and guests, the same way: a handle nobody has stays as
  // written, and so matches no one and is dropped (`calendarInviteFromModel`).
  if (output.inviteFromCharacterId) {
    resolved.inviteFromCharacterId =
      sender(output.inviteFromCharacterId) ?? output.inviteFromCharacterId;
  }
  if (output.inviteGoingCharacterIds) {
    resolved.inviteGoingCharacterIds = output.inviteGoingCharacterIds.map((id) =>
      id ? (sender(id) ?? id) : id
    ) as typeof output.inviteGoingCharacterIds;
  }
  return resolved;
}

/** Whether a stored texts or DMs surface has a message from this character. */
function carriesMessagesFrom(surfaces: NewTurnSurface[], characterId: string): boolean {
  return surfaces.some((surface) => {
    if (surface.type === IMESSAGE_TYPE) {
      const payload = surface.payload as { notifications: Array<{ characterId: string }> };
      return payload.notifications.some((n) => n.characterId === characterId);
    }
    if (surface.type === DM_TYPE) {
      return (surface.payload as { characterId: string }).characterId === characterId;
    }
    return false;
  });
}

/** Refuses a beat while someone in the story is still to reply (pauses.ts). */
function assertNoReplyPending(session: { replyDueAt: Date | null }): void {
  // The story goes on around the wait (PAUSE_STORY_GOES_ON): nothing refused.
  if (!replyBlocks(env.PAUSE_STORY_GOES_ON)) return;
  if (!session.replyDueAt) return;
  const left = session.replyDueAt.getTime() - Date.now();
  if (left > 0) throw new ReplyPendingError(Math.max(1, Math.ceil(left / 1000)));
}

/** Whether a beat is someone's messages, texts or DMs, the newest from them. */
function isReplyFrom(
  value: { surfaceKind?: string | null; notifications?: Array<{ senderCharacterId: string }> },
  characterId: string,
  sender: (handle: string) => string | undefined
): boolean {
  if (value.surfaceKind !== IMESSAGE_TYPE && value.surfaceKind !== DM_TYPE) return false;
  const newest = value.notifications?.[0]?.senderCharacterId;
  return newest !== undefined && (sender(newest) ?? newest) === characterId;
}

/** Texts and DMs are written alike: a reply's are moved into the app it's owed in. */
function inReplyApp<T extends { surfaceKind?: string | null }>(
  value: T,
  channel: 'texts' | 'dms'
): T {
  if (value.surfaceKind !== IMESSAGE_TYPE && value.surfaceKind !== DM_TYPE) return value;
  return { ...value, surfaceKind: channel === 'dms' ? DM_TYPE : IMESSAGE_TYPE };
}

/**
 * How long a request waits on a life's outcome: the answer that asks for it
 * (`settleLifeAnswer`), and a next beat that finds it being worked out.
 */
export const LIFE_OUTCOME_DEADLINE_MS = 20_000;

/**
 * How many tries at one choice's outcome, cut short by the settle's own time
 * limit, are taken back (`endCutOffConsequenceAttempt`). Past this a cut-off
 * counts like any failed attempt, so an outcome writer that is always too slow
 * uses up `CONSEQUENCE_ATTEMPT_BUDGET`, the outcome is abandoned, and the life
 * goes on without it. Two: enough for a slow moment, never a stuck life.
 */
export const FORGIVEN_SETTLE_TRIES = 2;

/**
 * How long the next beat of a life gives to settling what is owed before it,
 * and how it waits on a settle another request holds. An object so a test can
 * shorten the waits; nothing else writes to it.
 */
export const lifeSettleTimes = {
  /** The settle's own share of the turn's deadline: the beat keeps the rest. */
  shareMs: 20_000,
  /** How long to wait on a settle another request holds. */
  waitMs: 15_000,
  /** How often that wait looks again. */
  pollMs: 250,
};

/**
 * The next beat of a life (the life game).
 *
 * A story writes its beat first and settles the last choice after or
 * alongside it. A life can't: what the choice came to (the bars it moved, the
 * line, a bar run out) is what the next situation is about. So the rule is:
 * **a life's beat is never written while an earlier choice is owed its
 * outcome, neither settled nor abandoned** (`settleLifeOwed`, and
 * `generateLifeTurn` checks again).
 *
 * Usually nothing is owed, because the answer settled it (`settleLifeAnswer`).
 * Otherwise it is settled here first, inside its own share of the turn's time
 * (`lifeSettleTimes.shareMs`), so the beat always has the rest to be written
 * in. What can't be settled now stops the request, with nothing written or
 * spent: an error the app retries, until the outcome is in or its attempts
 * are used up and it is abandoned, when the life goes on without it.
 *
 * An open beat is returned as it is, free.
 */
async function advanceLife(
  userId: string,
  sessionId: string,
  open: TurnWithChoices | null,
  deps: AdvanceDeps,
  waitStartedAt: number
): Promise<TurnWithChoices> {
  if (open) return open;
  const tail = await lifePlay.lifeTail(sessionId);
  // The life's last situation is answered: only its outcome is owed, which is
  // free, and then the life has ended, whatever the battery says. An outcome
  // given up on still ends it (`finishLifeIfDue`).
  if (tail?.lastAnswered) {
    await settleLifeOwed(userId, sessionId, deps);
    await lifePlay.finishLifeIfDue(userId, sessionId);
    return endingOf(sessionId);
  }
  // At a stage break the next stage starts only when the app asks for it
  // (`how`): until then nothing is checked, written or spent.
  if (tail?.atBreak && !deps.episodeStart) throw new StageBreakError();
  await assertMayPlay(userId);
  await settleLifeOwed(userId, sessionId, deps);
  // The outcome just settled may have ended the life early (`earlyEnd`).
  if ((await lifePlay.lifeTail(sessionId))?.ended) return endingOf(sessionId);
  return generateTurn(userId, sessionId, { ...deps, waitStartedAt });
}

/**
 * Settles a life's owed outcomes, strictly oldest first, and returns only when
 * none is left owed. Throws at the first it can't settle, and never goes on to
 * a later one:
 *
 * - a failure with attempts left: that failure (the request fails, nothing is
 *   written; the next request tries again). With none left the turn is
 *   abandoned (`settleConsequences`) and the next is settled.
 * - held by another request (the answer's own settle): waits for it, up to
 *   `lifeSettleTimes.waitMs`, taking it over if it is given up; then
 *   `GenerationInProgressError`, which says to come back in a moment.
 * - still running when the settle's share of the time is up: the same error,
 *   and the first `FORGIVEN_SETTLE_TRIES` such tries on a choice are
 *   not counted (`endCutOffConsequenceAttempt`); later ones are, so a writer
 *   that is always too slow ends in the outcome abandoned, never a stuck life.
 */
async function settleLifeOwed(
  userId: string,
  sessionId: string,
  deps: GenerationDeps
): Promise<void> {
  const owed = await sessionReader.findTurnsOwedConsequences(db, sessionId);
  const until = Date.now() + lifeSettleTimes.shareMs;
  for (const owedTurn of owed) {
    const waitUntil = Date.now() + lifeSettleTimes.waitMs;
    for (;;) {
      const left = until - Date.now();
      if (left <= 0) throw new GenerationInProgressError();
      const outcome = await settleInShare(userId, owedTurn.id, left, deps);
      if (outcome === 'settled') break;
      if (outcome === 'out_of_time') throw new GenerationInProgressError();
      // Held by another request: look again shortly, for as long as the wait allows.
      if (Date.now() >= waitUntil || deps.signal?.aborted) throw new GenerationInProgressError();
      await new Promise((resolve) => setTimeout(resolve, lifeSettleTimes.pollMs));
    }
  }
}

/**
 * One try at an owed outcome, given `ms`. `settled` when it is in or was
 * abandoned; `held` when another request has it; `out_of_time` when this try
 * was still running at `ms`, in which case its attempt is taken back. A real
 * failure is thrown.
 */
async function settleInShare(
  userId: string,
  turnId: string,
  ms: number,
  deps: Pick<GenerationDeps, 'generator' | 'signal'>
): Promise<'settled' | 'held' | 'out_of_time'> {
  // Counted before, so only an attempt this try started is ever taken back.
  const attemptsBefore = await sessionReader.consequenceAttempts(db, turnId);
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new AbortController();
  const signal = deps.signal ? AbortSignal.any([cut.signal, deps.signal]) : cut.signal;
  const work = settleConsequences(userId, turnId, { generator: deps.generator, signal }).then(
    (done) => (done ? ('settled' as const) : ('held' as const))
  );
  const clock = new Promise<'out_of_time'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      cut.abort();
      resolve('out_of_time');
    }, ms);
  });
  try {
    const outcome = await Promise.race([work, clock]);
    if (outcome !== 'out_of_time') return outcome;
  } catch (error) {
    // Our own cut, surfacing as the call's failure: not the outcome failing.
    if (!timedOut) throw error;
  } finally {
    clearTimeout(timer);
  }
  // The work may still be running and may yet land (its claim is guarded);
  // whatever it does, this try is not held against the turn. Its own late
  // failure is swallowed here, having nobody left to tell.
  work.catch(() => {});
  if (await sessionReader.turnHasResolvedConsequences(db, turnId)) return 'settled';
  // The first few cut-offs are taken back; after that each counts, and the
  // one that uses up the budget abandons the outcome, as a failure would.
  const attempts = await sessionWriter.endCutOffConsequenceAttempt(
    db,
    turnId,
    attemptsBefore,
    FORGIVEN_SETTLE_TRIES
  );
  // Nothing to end: an earlier cut-off try, failing late, may have used up the
  // budget and abandoned the outcome meanwhile. Then it is no longer owed.
  if (attempts === null && (await sessionReader.turnHasAbandonedConsequences(db, turnId))) {
    return 'settled';
  }
  if (attempts !== null && attempts >= CONSEQUENCE_ATTEMPT_BUDGET) {
    await sessionWriter.abandonConsequences(db, turnId);
    return 'settled';
  }
  return 'out_of_time';
}

/**
 * Settles what a life's answer came to, while the reader waits on it
 * (`POST .../answer`, the life game), so the app can show it at once.
 *
 * Never throws: the answer is already saved, and an outcome that can't be
 * written now is written before the next beat (`advanceLife`). Bounded by
 * `LIFE_OUTCOME_DEADLINE_MS`, and a try cut short by that limit is not
 * counted against the turn. A repeat of the answer that finds the first
 * call's settle still running waits on it, within the same limit, so both
 * return the one result. True when the outcome is in.
 */
export async function settleLifeAnswer(
  userId: string,
  turnId: string,
  deps: Pick<GenerationDeps, 'generator' | 'signal'> = {}
): Promise<boolean> {
  const until = Date.now() + LIFE_OUTCOME_DEADLINE_MS;
  try {
    for (;;) {
      const left = until - Date.now();
      if (left <= 0) break;
      const outcome = await settleInShare(userId, turnId, left, deps);
      if (outcome !== 'held' || deps.signal?.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, lifeSettleTimes.pollMs));
    }
  } catch (error) {
    logLaterFailure(turnId, error);
  }
  return sessionReader.turnHasResolvedConsequences(db, turnId).catch(() => false);
}
