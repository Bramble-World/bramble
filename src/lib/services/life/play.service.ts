import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  eventParticipants,
  events,
  personRelationships,
  persons,
  personStandings,
  playerLife,
  playerLifeChanges,
  storylines,
  storylineSessions,
  storyTurns,
  turnChoices,
  users,
} from '@/db/schema/tables';
import { getGenerator, type Generator } from '@/lib/ai';
import { runOnceMore } from '@/lib/ai/once-more';
import type { DeepPartial } from '@/lib/ai/prompt';
import {
  lifeConsequencePrompt,
  lifeStagePrompt,
  lifeTurnPrompt,
  SITUATION_MAX_WORDS,
  type LifeCastMember,
  type LifeConsequenceOutput,
  type LifeTurnOutput,
  type LifeVars,
} from '@/lib/ai/prompts/life-play.prompt';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import type { TurnOutput } from '@/lib/ai/prompts/turn.prompt';
import { forkDue, forksUsed, readFork, type ForkFault } from '@/lib/life/forks';
import { readGroups, type LifeGroup } from '@/lib/life/groups';
import {
  MAX_JOINERS_PER_STAGE,
  MAX_LIFE_CAST,
  JOINER_LIMITS,
  admitJoiners,
  type Joiner,
} from '@/lib/life/joiners';
import { moneyMove, spendableCents } from '@/lib/life/money';
import {
  ageNow,
  castStanding,
  correctedKind,
  kindChange,
  romanceRefusal,
  romanceRefusalLine,
  romanceUnstated,
  type CastKind,
} from '@/lib/life/cast-kind';
import { bankMoved, buildLifeSurfaces, lifeBeatWords, peopleOn } from '@/lib/life/surfaces';
import { track } from '@/lib/analytics/analytics';
import {
  advanceClock,
  ageAsked,
  dateAsked,
  nextBirthday,
  ageOn,
  dateLabelOf,
  latestStamp,
  maxJumpMonths,
  monthsBetween,
} from '@/lib/life/clock';
import {
  ADULT_AGE,
  crisisDue,
  healthStillEmpty,
  jumpOutranAdulthood,
  leaksTwist,
  lifeContentRejection,
  mayRevealTwist,
  readCrises,
  twistRevealDue,
  withoutTwist,
} from '@/lib/life/guard';
import { twistPlayTells } from '@/lib/life/twist-play-tells';
import { getLifeCheck, type LifeCheck } from '@/lib/onboarding/safety';
import { BARS, type Bar, type Bars } from '@/lib/life/deal/types';
import { readLifeSheet, type LifeSheet } from '@/lib/life/deal/sheet';
import {
  FINE_STEP,
  FULL_BEATS,
  MAX_SUMMARY,
  addFacts,
  applyBarSteps,
  fitToTier,
  withBankStep,
  lifeResult,
  outcomePersonIds,
  readFacts,
  readInto,
  readOutcome,
  readSummaries,
  shapeHistory,
  tidyLine,
  tidyReason,
  type Into,
  type LifeBeat,
  type LifeFact,
  type LifeOutcome,
  type LifeResult,
} from '@/lib/life/play';
import { readRoll, readStakes, type StoredRoll } from '@/lib/life/roll';
import { marksToStore, readMarks, type LifeMarks } from '@/lib/life/marks';
import { areaTaken, pickArea } from '@/lib/life/areas';
import { bornYear, deathDue, situationSeed, situationTaken } from '@/lib/life/deaths';
import {
  END_PHRASES,
  FATAL_CHANCE,
  HEALTH_CRISES_TO_END,
  earlyEnd,
  disasterIsFatal,
  healthCrisisRun,
  rollFinalAge,
  type LifeEndReason,
} from '@/lib/life/life-end';
import {
  finalDue,
  landsTurningPoint,
  paceUntil,
  stageBreakDue,
  stageEndsOn,
  stageStartsOn,
  tidyHook,
  turningPoint,
  type TurningPoint,
} from '@/lib/life/stage-end';
import { newSeed } from '@/lib/life/deal/rng';
import type { LifeEnd } from '@/lib/life/ending';
import { failureCode } from '@/lib/life/shown';
import { LAST_STAGE, stageForAge } from '@/lib/life/stages';
import { baselineFor } from '@/lib/life/standing';
import { STAT_MIDDLE, statCells } from '@/lib/life/your-life';
import {
  BANK_TYPE,
  DM_TYPE,
  EMAIL_TYPE,
  GROUP_TYPE,
  IMESSAGE_TYPE,
  resolveSurfaces,
  surfaceHistoryLine,
  type LifeSurfaceKind,
  type SurfacePerson,
} from '@/lib/surfaces';
import { receivableSurfaceKinds } from '@/lib/surfaces/receivable';
import {
  GenerationInProgressError,
  GenerationUnusableError,
  NotFoundError,
  StageBreakError,
  UpstreamBusyError,
} from '@/lib/utils/errors';
import { beatDraft, type BeatDraft } from '../generation/beat-draft';
import { assertMayPlay } from '../sessions/energy.service';
import * as sessionReader from '../sessions/sessions.reader';
import * as sessions from '../sessions/sessions.service';
import type { PublicSession, TurnWithChoices } from '../sessions/sessions.types';
import * as sessionWriter from '../sessions/sessions.writer';
import * as tab from '../phone/tab.service';
import { fadeLifePeople, markSeenInLife } from './fade.service';
import * as lifeState from './life.service';
import { lockPlayerLife } from './your-life.service';
import {
  childLeftOutLine,
  childOnlyListed,
  childSenders,
  childTextsLine,
  tooYoungToText,
  withoutChildSenders,
} from '@/lib/life/child-texts';
import { tabCategory } from '@/lib/phone/tab/category';
import { driftSaidOn } from './drift-said.service';

/**
 * Playing a life (the life game, unit B2a): writing its situations and what
 * each choice came to.
 *
 * A session whose storyline has a life sheet is written here, never by the
 * story writer. `generateTurn` and the consequence step (turns.service.ts)
 * hand a life's session over after their own checks; everything a story has
 * that a life doesn't is simply never reached: no timeline beats are written,
 * no pause is set, no episode is counted, no morning text is owed, and the
 * account's own facts (`player_canon`) and mood are neither read nor written.
 *
 * One beat is: the last choice's consequences settled first (so the bars and
 * "what happened" are the next situation's facts), then the situation written
 * by `life.turn`, then the clock moved by however long the writer said passed
 * (`advanceClock`). A choice is rolled when it's picked (`roll.service.ts`),
 * and `life.consequence` is told the roll.
 *
 * Unit B2b adds, all of it here and in `src/lib/life`: big forks (`forks.ts`),
 * every surface a story has plus group chats, all on the life's clock
 * (`surfaces.ts`), the bank tied to the money bar (`money.ts`), people joining
 * the cast (`joiners.ts`), and closeness fading by life-years (`fade.ts`).
 */

type Deps = {
  generator?: Generator;
  signal?: AbortSignal;
  waitStartedAt?: number;
  onDraft?: (draft: BeatDraft) => void;
  onRestart?: () => void;
  onGenerating?: () => void;
  later?: (work: () => Promise<void>) => void;
  /** The moderation every beat and outcome goes through. Defaults to `getLifeCheck()`. */
  check?: LifeCheck;
  /** The app asking can show phone apps (`clientShowsPhoneApps`). Absent, it can't. */
  phoneApps?: boolean;
  /** The app asking can show an email and a boarding pass. Absent, it can't. */
  moreSurfaces?: boolean;
  /**
   * How the app asked to go on from a break (`POST .../turn`'s `how`). At a
   * life's stage break the next stage starts only when this is given.
   */
  episodeStart?: 'countdown' | 'tap';
};

/**
 * What a life's situation may arrive on for this reader: exactly what a
 * story's beat may (`receivableSurfaceKinds`: texts for everyone; DMs, the
 * bank and invites where `PHONE_APPS` covers them and their app shows them;
 * an email and a boarding pass likewise under `MORE_SURFACES`), and a group
 * chat, which every app that plays lives can show. A life is never the first
 * story, and has no held first beat.
 */
export function lifeSurfaceKinds(audience: {
  isAdmin: boolean;
  isGuest: boolean;
  phoneApps?: boolean;
  moreSurfaces?: boolean;
}): readonly LifeSurfaceKind[] {
  return [...receivableSurfaceKinds({ ...audience, firstStory: false }), GROUP_TYPE];
}

/**
 * How many times a beat or an outcome is written before giving up, when what
 * came back was thrown away (the twist said too soon, or moderation's
 * verdict). Giving up is a failed generation: nothing is stored or spent.
 */
export const LIFE_WRITE_ATTEMPTS = 3;

/**
 * The check on an outcome couldn't run (moderation is down). The same 429 as
 * a beat that couldn't be checked, and its own class so the consequence step
 * can tell it from the outcome failing: the attempt is taken back, never
 * counted toward the outcome being abandoned.
 */
export class LifeCheckUnavailableError extends UpstreamBusyError {}

/** Someone in the life, with the person behind the character. */
type CastMember = LifeCastMember & {
  personId: string;
  /** The character's age when they joined; null for the cast the life was dealt. */
  joinedAtAge: number | null;
  /** What kind of person they are, and how old the character was when they were born (`cast-kind.ts`). */
  kind: CastKind;
  bornAtAge: number | null;
  /** The character's age and the life's date when they died; null while they live. */
  diedAtAge: number | null;
  diedOn: string | null;
};

/** A beat of a life with what the server keeps beside it. */
export type ReadBeat = LifeBeat & {
  id: string;
  forkSpent?: boolean;
  /** What the server decided the situation is (`LifeMarks`). */
  marks: LifeMarks;
  /** Whether it has been answered. */
  answered: boolean;
  /** Its stored outcome, once settled. */
  outcome: LifeOutcome | null;
};

/** A life as it stands, read for one beat or one outcome. */
type LifeState = {
  userId: string;
  sessionId: string;
  storylineId: string;
  sheet: LifeSheet;
  age: number;
  stage: number;
  date: string;
  startedOn: string;
  bars: Bars;
  facts: LifeFact[];
  summaries: Record<string, string>;
  into: Into | null;
  /** Whether the twist has been revealed to the player. */
  twistRevealed: boolean;
  /** Per empty bar, the beat its crisis was last announced on. */
  crises: Record<string, number>;
  /** The life's group chats. */
  groups: LifeGroup[];
  /** Everyone living but the character: who a situation can be about, or from. */
  cast: CastMember[];
  /** Everyone in the life who has died (`deaths.ts`). */
  dead: CastMember[];
  /** The age the life ends at of old age, once rolled (`rollFinalAge`). */
  finalAge: number | null;
  /** Whether the session has ended. */
  ended: boolean;
  /** The character's own id in the cast, for surfaces. */
  self: { id: string; personId: string } | null;
  /** Every beat so far, oldest first; only the latest carry their texts and choices. */
  /** Each with whether it is a fork given up on, whose slot is used (`forksUsed`). */
  beats: ReadBeat[];
};

/** How many of the latest beats are read with their texts and choices. */
const BEATS_IN_FULL = FULL_BEATS + 1;

/** The life on this session, or null when it isn't one (or isn't theirs). */
export async function readLife(userId: string, sessionId: string): Promise<LifeState | null> {
  const [row] = await db
    .select({
      storylineId: storylines.id,
      sheet: storylines.lifeSheet,
      age: storylineSessions.age,
      stage: storylineSessions.stage,
      date: storylineSessions.lifeDate,
      startedOn: storylineSessions.lifeStartedOn,
      facts: storylineSessions.lifeFacts,
      summaries: storylineSessions.lifeSummaries,
      into: storylineSessions.lifeInto,
      twistRevealedAt: storylineSessions.twistRevealedAt,
      crises: storylineSessions.lifeCrises,
      groups: storylineSessions.lifeGroups,
      finalAge: storylineSessions.lifeFinalAge,
      endedAt: storylineSessions.endedAt,
      happiness: playerLife.happiness,
      health: playerLife.health,
      money: playerLife.money,
      reputation: playerLife.reputation,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(playerLife, eq(playerLife.userId, storylineSessions.userId))
    .where(and(eq(storylineSessions.id, sessionId), eq(storylineSessions.userId, userId)))
    .limit(1);
  const sheet = row ? readLifeSheet(row.sheet) : null;
  if (!row || !sheet || row.age === null || row.stage === null || !row.date || !row.startedOn) {
    return null;
  }

  const [people, light] = await Promise.all([
    db
      .select({
        characterId: characters.id,
        personId: characters.personId,
        description: characters.description,
        joinedAtAge: characters.joinedAtAge,
        lifeKind: characters.lifeKind,
        bornAtAge: characters.bornAtAge,
        diedAtAge: characters.diedAtAge,
        diedOn: characters.diedOn,
        name: persons.name,
        pronouns: persons.pronouns,
        isSelf: persons.isSelf,
        closeness: personStandings.closeness,
        trust: personStandings.trust,
        tension: personStandings.tension,
        line: personStandings.line,
        memory: personStandings.memory,
      })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .leftJoin(
        personStandings,
        and(eq(personStandings.personId, persons.id), eq(personStandings.userId, userId))
      )
      .where(eq(characters.storylineId, row.storylineId))
      .orderBy(asc(characters.createdAt), asc(characters.id)),
    db
      .select({
        id: storyTurns.id,
        turnOrder: storyTurns.turnOrder,
        age: storyTurns.age,
        date: storyTurns.lifeDate,
        kind: storyTurns.lifeKind,
        forkSpent: storyTurns.lifeForkSpent,
        marks: storyTurns.lifeMarks,
        selectedChoiceId: storyTurns.selectedChoiceId,
        headline: storyTurns.headline,
        narrative: storyTurns.narrativeContent,
        outcome: storyTurns.outcome,
      })
      .from(storyTurns)
      .where(and(eq(storyTurns.sessionId, sessionId), isNull(storyTurns.setAsideAt)))
      .orderBy(asc(storyTurns.turnOrder)),
  ]);

  const others = people.filter((p) => !p.isSelf);
  const relationships = others.length
    ? await db
        .select({
          a: personRelationships.personAId,
          b: personRelationships.personBId,
          type: personRelationships.relationshipType,
        })
        .from(personRelationships)
        .where(
          and(
            eq(personRelationships.userId, userId),
            or(
              inArray(
                personRelationships.personAId,
                others.map((p) => p.personId)
              ),
              inArray(
                personRelationships.personBId,
                others.map((p) => p.personId)
              )
            )
          )
        )
    : [];
  const self = people.find((p) => p.isSelf);
  const relationshipOf = (personId: string) =>
    relationships.find(
      (r) =>
        (r.a === personId && r.b === self?.personId) || (r.b === personId && r.a === self?.personId)
    )?.type ?? null;

  // The latest beats with everything on them; the rest as their one line.
  const fullIds = light.slice(-BEATS_IN_FULL).map((turn) => turn.id);
  const full = fullIds.length
    ? await sessionReader.listTurns(db, fullIds)
    : ([] as TurnWithChoices[]);
  const fullById = new Map(full.map((turn) => [turn.id, turn]));

  return {
    userId,
    sessionId,
    storylineId: row.storylineId,
    sheet,
    age: row.age,
    stage: row.stage,
    date: row.date,
    startedOn: row.startedOn,
    bars: {
      happiness: row.happiness ?? sheet.bars.happiness,
      health: row.health ?? sheet.bars.health,
      money: row.money ?? sheet.bars.money,
      reputation: row.reputation ?? sheet.bars.reputation,
    },
    facts: readFacts(row.facts),
    summaries: readSummaries(row.summaries),
    into: readInto(row.into),
    twistRevealed: row.twistRevealedAt !== null,
    crises: readCrises(row.crises),
    groups: readGroups(row.groups),
    finalAge: row.finalAge,
    ended: row.endedAt !== null,
    ...splitCast(
      others.map((p) => {
        const relationship = relationshipOf(p.personId);
        return {
          characterId: p.characterId,
          personId: p.personId,
          joinedAtAge: p.joinedAtAge,
          diedAtAge: p.diedAtAge,
          diedOn: p.diedOn,
          name: p.name,
          pronouns:
            p.pronouns === 'she' || p.pronouns === 'he' || p.pronouns === 'they'
              ? p.pronouns
              : null,
          relationship,
          description: p.description,
          // Stored for anyone who joined or was dealt since kinds were kept;
          // read from the deal's words for a life dealt before (`castStanding`).
          ...castStanding({ kind: p.lifeKind, bornAtAge: p.bornAtAge, relationship }),
          standing:
            p.closeness !== null && p.trust !== null && p.tension !== null
              ? { closeness: p.closeness, trust: p.trust, tension: p.tension }
              : baselineFor(relationship),
          line: p.line,
          memory: p.memory,
        };
      })
    ),
    self: self ? { id: self.characterId, personId: self.personId } : null,
    beats: light.flatMap((turn) => {
      // Only a life's own beats: each carries its age and date.
      if (turn.age === null || !turn.date) return [];
      const outcome = readOutcome(turn.outcome);
      const line = outcome?.line ?? null;
      return [
        {
          ...asBeat({ ...turn, age: turn.age, date: turn.date, line }, fullById.get(turn.id)),
          ...(turn.forkSpent ? { forkSpent: true } : {}),
          marks: readMarks(turn.marks),
          answered: turn.selectedChoiceId !== null,
          outcome,
        },
      ];
    }),
  };
}

/** The cast as the living and the dead. */
function splitCast(all: CastMember[]): { cast: CastMember[]; dead: CastMember[] } {
  return {
    cast: all.filter((member) => member.diedAtAge === null),
    dead: all.filter((member) => member.diedAtAge !== null),
  };
}

/** A stored turn as a prompt reads it. */
function asBeat(
  turn: {
    id: string;
    turnOrder: number;
    age: number;
    date: string;
    kind: string | null;
    headline: string | null;
    narrative: string;
    /** Its "what happened", once the consequences are in. */
    line: string | null;
  },
  full: TurnWithChoices | undefined
): LifeBeat & { id: string } {
  const offered = (full?.choices ?? []).filter((choice) => !choice.typed);
  const picked = full?.choices.find((choice) => choice.id === full.selectedChoiceId) ?? null;
  // Texts as they were sent, oldest first; anything else the beat arrived on
  // (a group chat, a DM, an email, money, an invite, a trip) as its one line.
  const texts = (full?.surfaces ?? []).flatMap((surface) =>
    surface.type === 'imessage_notifications'
      ? [...surface.notifications].reverse().map((n) => `${n.sender.name}: ${n.text}`)
      : [surfaceHistoryLine(surface)]
  );
  return {
    id: turn.id,
    turnOrder: turn.turnOrder,
    stage: stageForAge(turn.age).stage,
    age: turn.age,
    date: turn.date,
    kind: turn.kind,
    headline: turn.headline,
    narrative: turn.narrative,
    texts,
    // A fork's options with their hints, as the reader saw them.
    choices: offered.map((choice) =>
      choice.hint ? `${choice.label} (${choice.hint})` : choice.label
    ),
    picked: picked ? (picked.typed ? (picked.reply ?? '') : picked.label) : null,
    typed: picked?.typed === true,
    tier: readRoll((picked as { roll?: unknown } | null)?.roll)?.tier ?? null,
    line: turn.line,
  };
}

/** What both writers are told of the life as it stands. */
function varsOf(life: LifeState, beats: readonly LifeBeat[] = life.beats): LifeVars {
  return {
    sheet: life.sheet,
    age: life.age,
    stage: life.stage,
    date: life.date,
    bars: life.bars,
    // Each with their age now, by the life's clock: the writers are told who
    // is a child and who is under 18, not left to work it out.
    cast: life.cast.map((member) => ({ ...member, age: ageNow(member.bornAtAge, life.age) })),
    facts: life.facts,
    into: life.into,
    startedOn: life.startedOn,
    twistRevealed: life.twistRevealed,
    history: shapeHistory(beats, life.stage, life.summaries),
    ...(life.dead.length
      ? {
          dead: life.dead.map((member) => ({
            name: member.name,
            relationship: member.relationship,
            diedAtAge: member.diedAtAge!,
          })),
        }
      : {}),
  };
}

/**
 * Writes the next situation of a life. `generateTurn` calls this once it has
 * found nothing open and nothing ended, so this starts where a model call
 * becomes necessary: the battery (or a guest's beat limit) is checked here,
 * exactly as for a story's beat, and a beat that fails to be written is never
 * saved, so it costs nothing.
 */
export async function generateLifeTurn(
  userId: string,
  session: PublicSession,
  deps: Deps = {}
): Promise<TurnWithChoices> {
  const waitFrom = Date.now();
  const sessionId = session.id;
  const { guestBeat, isAdmin } = await assertMayPlay(userId);

  const life = await readLife(userId, sessionId);
  if (!life) throw new NotFoundError('Session', sessionId);

  // Never while an earlier choice is owed its outcome: what it came to is
  // this situation's starting point. `advanceLife` settles before it gets
  // here; anything still owed means another request is settling it now.
  if ((await sessionReader.findTurnsOwedConsequences(db, sessionId)).length > 0) {
    throw new GenerationInProgressError();
  }

  // Nothing is written into a life that has ended, or whose last situation
  // has been answered (its outcome ends it, `workOutLifeConsequences`).
  const lastBeat = life.beats.at(-1);
  if (life.ended || (lastBeat?.marks.last && lastBeat.answered)) {
    throw new GenerationInProgressError();
  }
  // A stage break: the turning point is answered, and the next stage starts
  // only when the app asks for it (`how`). Nothing is written or spent before.
  const atBreak = stageBreakDue({
    ended: life.ended,
    sessionStage: life.stage,
    last: lastBeat
      ? {
          endsStage: lastBeat.marks.endsStage === true,
          answered: lastBeat.answered,
          age: lastBeat.age,
        }
      : null,
  });
  if (atBreak && !deps.episodeStart) throw new StageBreakError();
  // The stage this situation is in, and where its clock starts from: the
  // next stage's first day after a break, if the life isn't there yet.
  const stage = atBreak ? life.stage + 1 : life.stage;
  const startsOn = stageStartsOn(life.startedOn, stage);
  const base = {
    startedOn: life.startedOn,
    date: atBreak && life.date < startsOn ? startsOn : life.date,
  };
  const baseAge = ageOn(life.startedOn, base.date);
  const now: LifeState = { ...life, stage, date: base.date, age: baseAge };

  const inStage = life.beats.filter((beat) => beat.stage === stage);
  const n = inStage.length + 1;
  const order = (lastBeat?.turnOrder ?? 0) + 1;
  const first = life.beats.length === 0;
  // The first situation of a new stage happens on the stage's first day: the
  // break is the jump, and the writer adds nothing to it.
  const opens = atBreak && life.date < startsOn;
  // The age the life ends at of old age: rolled once, as its last stage
  // starts, from health as it stands then, and kept on the server.
  const finalAge = stage >= LAST_STAGE ? await finalAgeOf(life) : null;
  // The life's last situation, of old age: the clock goes to that age.
  const final = finalDue({ stage, inStage: n, age: baseAge, finalAge });
  const endsOn = stageEndsOn(life.startedOn, stage, finalAge);
  // The beat of the life's first situation at 18 or older (this one, if it
  // is the first): health's crisis rules are an adult's from there.
  const adultFrom =
    life.beats.find((beat) => beat.age >= ADULT_AGE)?.turnOrder ??
    (baseAge >= ADULT_AGE ? order : null);
  // A crisis is said once per emptying, not on every beat a bar stays empty.
  const crisis = crisisDue(life.bars, life.crises, order, adultFrom);
  // Which health crisis in a row this is: the second ends the life if health
  // is still empty after it (`earlyEnd`). The count starts fresh at 18.
  const healthRun = healthCrisisRun({
    healthDue: crisis.due.includes('health'),
    stillEmpty: healthStillEmpty(life.crises, adultFrom),
    lastRun: life.beats.findLast((beat) => beat.marks.healthRun)?.marks.healthRun ?? 0,
  });
  const mayRevealHere = !life.twistRevealed && mayRevealTwist(stage, n);
  // The latest it can come out: this situation is told it must reveal it, and
  // the reveal is stamped with it whatever the writer does.
  const mustReveal = !life.twistRevealed && twistRevealDue(stage, n);
  // The stage's turning point (stage-end.ts): may land from the 12th
  // situation, must at the 16th. Never on the twist's reveal, which is its
  // own situation and always comes first.
  const due = final ? 'no' : turningPoint(stage, n);
  const turning: TurningPoint = due === 'may' && mustReveal ? 'no' : due;
  // A big fork: the server's call, from how far into the stage this is and
  // how many forks it has had. Never on a crisis or the twist's reveal, which
  // are their own situations; it stays due and is asked for on the next.
  // Never on the stage's forced turning point or the life's last situation.
  const fork =
    crisis.due.length === 0 &&
    !mustReveal &&
    !final &&
    turning !== 'must' &&
    forkDue(stage, n, forksUsed(inStage));
  // Someone in the cast dies in this situation (`deathDue`): the server's
  // call, by their age on the life's clock, and never in a situation that is
  // already something else (`situationTaken`). Never in a guest's life.
  const everyone = [...life.cast, ...life.dead];
  const dyingId =
    guestBeat !== null
      ? null
      : deathDue({
          stage,
          characterAge: baseAge,
          cast: everyone,
          deathsInStage: life.dead.filter(
            (member) => stageForAge(member.diedAtAge!).stage === stage
          ).length,
          taken: situationTaken({
            first,
            opensStage: atBreak,
            final,
            fork,
            mustReveal,
            crisis: crisis.due.length > 0,
            turning,
          }),
          seed: situationSeed(sessionId, order),
        });
  const dying = life.cast.find((member) => member.characterId === dyingId) ?? null;
  // A death is its own situation: the twist doesn't come out in it.
  const mayReveal = mayRevealHere && dying === null;
  // What this situation is about (`pickArea`): the server's call, by age,
  // never the last one's area, and none on a situation that is already
  // something else. Seeded by the beat, so a rewrite draws the same.
  const area = pickArea({
    age: baseAge,
    previous: life.beats.findLast((beat) => beat.marks.area)?.marks.area ?? null,
    taken: areaTaken({
      fork,
      crisis: crisis.due.length > 0,
      dies: dying !== null,
      mustReveal,
      turning,
      final,
    }),
    seed: situationSeed(sessionId, order),
  });
  // Whether the last situation had a romantic mark that said nobody, which
  // was dropped (`romanceUnstated`): this one's writer is told.
  const lastUnstated = lastBeat
    ? (
        await db
          .select({ stakes: turnChoices.stakes })
          .from(turnChoices)
          .where(eq(turnChoices.turnId, lastBeat.id))
      ).some((choice) => readStakes(choice.stakes).romanceDropped === true)
    : false;
  // What this reader's phone can show, and so what the beat may arrive on.
  const kinds = lifeSurfaceKinds({
    isAdmin,
    isGuest: guestBeat !== null,
    phoneApps: deps.phoneApps,
    moreSurfaces: deps.moreSurfaces,
  });
  // The life's own account, for a bank beat: what it may pay out of.
  const balanceCents = kinds.includes(BANK_TYPE) ? await tab.tabBalanceCents(userId) : 0;
  // What the stage allows of this jump: paced so its time lasts as long as
  // the stage can (`paceUntil`), and never past its last day.
  // In days, and the server's: whatever jump the writer asks for is held to
  // it, so the date is legal without the writer doing a sum.
  const limit = {
    mostMonths: maxJumpMonths(stage),
    notAfter: paceUntil({ date: base.date, endsOn, stage, inStage: n }),
  };
  /** The clock on a date, as the beat is stamped: the months since the last beat's date. */
  const stamped = (date: string) => ({
    date,
    age: ageOn(life.startedOn, date),
    stage,
    jumpMonths: monthsBetween(life.date, date),
  });
  /** The last situation is stamped at the age the life ends at. */
  const finalDate = final && endsOn && endsOn > base.date ? endsOn : base.date;
  const vars = {
    ...varsOf(now),
    surfaces: kinds,
    groups: life.groups,
    ...(kinds.includes(BANK_TYPE) ? { balanceCents } : {}),
    decision: {
      fork,
      // The last situation's romantic mark said nobody and was dropped.
      ...(lastUnstated ? { romanceUnstated: true } : {}),
      inStage: n,
      luckInStage: inStage.filter((beat) => beat.kind === 'luck').length,
      mayReveal: mayReveal || mustReveal,
      mustReveal,
      turning,
      ...(final ? { final: true } : {}),
      ...(atBreak ? { opensStage: true } : {}),
      ...(area ? { area } : {}),
      ...(dying
        ? {
            dies: {
              name: dying.name,
              relationship: dying.relationship,
              age: ageNow(dying.bornAtAge, baseAge),
            },
          }
        : {}),
      // What the beat can be stamped with, so the writer needn't work it out.
      latest: first
        ? { date: life.date, age: life.age }
        : opens
          ? { date: base.date, age: baseAge }
          : final
            ? { date: finalDate, age: ageOn(life.startedOn, finalDate) }
            : latestStamp(base, stage, 0, limit),
    },
    crisis: crisis.due,
  };
  /** Where the clock stands once this much has passed. Nothing passes before the first beat. */
  const clockAfter = (amount: number, unit: LifeTurnOutput['sinceUnit']) =>
    first
      ? stamped(life.date)
      : opens
        ? stamped(base.date)
        : final
          ? stamped(finalDate)
          : stamped(advanceClock(base, { amount, unit }, stage, 0, limit).date);

  // Whoever dies in this situation sends nothing in it.
  const present = life.cast.filter((member) => member.characterId !== dyingId);
  const sender = idResolver(present.map((member) => member.characterId));
  const surfaceCast = [
    ...present.map((member) => ({
      id: member.characterId,
      personId: member.personId,
      name: member.name,
      isSelf: false,
    })),
    ...(life.self ? [{ ...life.self, name: life.sheet.name, isSelf: true }] : []),
  ];
  /** The writer's fields as a story beat's, so a life's texts are built by the same code. */
  const asStoryFields = (
    written: Pick<
      DeepPartial<LifeTurnOutput>,
      'headline' | 'clockTime' | 'notifications' | 'narrative' | 'choices'
    > & { surfaceKind?: 'none' | typeof IMESSAGE_TYPE },
    date: string
  ): DeepPartial<TurnOutput> => ({
    headline: written.headline,
    surfaceKind: written.surfaceKind,
    clockTime: written.clockTime,
    // The lock screen shows the life's date, worked out by the server; only
    // once the writer has reached the texts, so nothing before them reads as done.
    ...(written.notifications !== undefined ? { dateLabel: dateLabelOf(date) } : {}),
    ...(written.notifications !== undefined
      ? {
          notifications: written.notifications.map((n) =>
            n?.senderCharacterId
              ? { ...n, senderCharacterId: sender(n.senderCharacterId) ?? '' }
              : n
          ),
        }
      : {}),
    narrative: written.narrative,
    ...(written.choices !== undefined ? { choices: [] } : {}),
  });

  const generator = deps.generator ?? getGenerator();
  const check = deps.check ?? getLifeCheck();
  const tells = twistPlayTells(life.sheet);
  const options = { signal: deps.signal, cacheKey: `life:${sessionId}` };

  // Everything that could refuse has: the model is asked now.
  deps.onGenerating?.();

  // Written whole, then checked, and only then shown: nothing of a beat is
  // streamed as it is written, because a part already sent can't be taken
  // back when the whole is thrown away.
  let accepted: {
    value: LifeTurnOutput;
    meta: { durationMs: number };
    clock: ReturnType<typeof clockAfter>;
    reveals: boolean;
  } | null = null;
  /** A writing so far asked for a jump past the 18th birthday and was thrown away. */
  let overshot = false;
  // An overshoot on the last write earns one more, so the writer is always
  // told the exact limit once before the beat is given up on. One, ever.
  let writes = LIFE_WRITE_ATTEMPTS;
  let overshootExtra = false;
  /** What was wrong with the fork last written, told to the next write. */
  let forkFault: ForkFault | null = null;
  // A fork fault first seen on the last write earns one more too, so the
  // writer is always told the fault once before the slot is used. One, ever.
  let forkExtra = false;
  // A small child still sending on the last write, in a way that can't be
  // taken out cleanly, earns one more too, told to leave them out. One, ever.
  let childExtra = false;
  /** Why the last writing was thrown away, in words, told to the next write. */
  let refused: string | null = null;
  for (let attempt = 1; attempt <= writes && !accepted; attempt++) {
    // Every write is told the latest date and the oldest age (the prompt's
    // "at the latest" line). After an overshoot it is also told that the last
    // one was thrown away, and the exact date and age this one is stamped.
    const told: typeof vars =
      overshot || forkFault || refused
        ? {
            ...vars,
            decision: {
              ...vars.decision,
              ...(overshot ? { overshot: true } : {}),
              ...(forkFault ? { forkFault } : {}),
              ...(refused ? { refused } : {}),
            },
          }
        : vars;
    /** This write was told what was wrong with the fork before it. */
    const toldFork: boolean = forkFault !== null;
    const { value, meta } = await runOnceMore(
      () => generator.run(lifeTurnPrompt, told, options),
      deps.signal
    );
    const clock = clockAfter(value.sinceAmount, value.sinceUnit);
    // Every word that could reach a screen or be kept: hints, facts, a group's
    // name, an email, a bank note, an invite, a trip (`lifeBeatWords`).
    // And the hook a turning point's break will show.
    const words = [...lifeBeatWords(value), value.stageHook];
    // The reveal: due now (stamped whatever was written), or the writer's
    // mark where the server said it may, and only on a beat that does say the
    // twist. A mark on a hint is no reveal, and the guard still applies to it.
    const reveals = mustReveal || (value.revealsTwist && mayReveal && leaksTwist(tells, words));
    // Written for an adult, stamped a minor: the writer asked for a jump that
    // reaches well into 18 and the stage held the clock under it. A jump
    // that only just crosses the birthday is held and kept.
    const asked = { amount: value.sinceAmount, unit: value.sinceUnit };
    const outran =
      !first &&
      !final &&
      !opens &&
      jumpOutranAdulthood(
        ageAsked(base, asked),
        clock.age,
        monthsBetween(nextBirthday(life.startedOn, ADULT_AGE - 1), dateAsked(base, asked))
      );
    const faulty: ForkFault | null = readFork(value.kind, fork, value.choices)?.fault ?? null;
    // Who a romantic choice may be toward (`romanceRefusal`): only the
    // person it says it is toward, in the life (`involves`) or outside it
    // (`romanceOutsideAge`), by the age the beat is stamped with. Who else
    // is on the beat refuses nothing, and a mark that says nobody is dropped
    // below, not refused.
    const romance = romanceRefusal({
      choices: value.choices.map((choice) => ({
        romance: choice.romance,
        involves: sender(choice.involvesCharacterId) ?? null,
        outsideAge: choice.romanceOutsideAge,
      })),
      cast: life.cast,
      characterAge: clock.age,
      // Who the beat is from, by its structured fields only: the backstop
      // for a move that names nobody in the life.
      senders: [
        ...value.notifications.map((n) => n.senderCharacterId),
        value.emailFromCharacterId,
        value.inviteFromCharacterId,
        value.bankCharacterId,
      ].flatMap((handle) => sender(handle) ?? []),
    });
    // A small child of the character's who sends something, or is put in a
    // group chat (`child-texts.ts`): written again, told why, while a write
    // is left. On the last write: someone only listed in a group is taken
    // off it and the beat kept; someone who sent something earns the beat one
    // more write, told to leave them out altogether (the narrative and the
    // choices of a beat they texted in are about that), and only if that one
    // still has them send is the beat kept with theirs taken out, as a plain
    // beat with nothing to reply to.
    const tooYoung = tooYoungToText(life.cast, clock.age);
    const childSent = childSenders(value, sender, tooYoung);
    const childAgain: boolean =
      childSent.length > 0 &&
      (attempt < writes || (!childExtra && !childOnlyListed(value, sender, tooYoung)));
    // A fork with something wrong with it is written again, told why, while
    // there is a write left; and if this is the last and it was never told,
    // it earns one more. After that it is repaired or given up on below,
    // never left due for ever.
    const forkAgain: boolean = faulty !== null && (attempt < writes || (!toldFork && !forkExtra));
    // A beat written past the birthday and stamped under it is never kept,
    // whatever else is true of it: it was written for an adult. It is written
    // again, told the limit, and if the writer never keeps to it the beat
    // fails (free, and asked for again).
    const rejected: string | null = outran
      ? 'age'
      : romance
        ? romance.reason
        : !life.twistRevealed && !reveals && leaksTwist(tells, words)
          ? 'twist'
          : forkAgain
            ? `fork_${faulty}`
            : childAgain
              ? 'child_texts'
              : // By the age the beat is stamped with, after its jump.
                await rejectedByCheck(check, words, clock.age);
    if (rejected) {
      forkFault = rejected === `fork_${faulty}` ? faulty : null;
      if (forkFault && attempt === writes) {
        forkExtra = true;
        writes += 1;
      }
      // Every refusal is explained to the next write, in our words: which
      // rule, and for romance who and why. The overshoot and a fork's fault
      // have their own lines.
      refused =
        rejected === 'age' || forkFault
          ? null
          : romance && rejected === romance.reason
            ? romanceRefusalLine({
                reason: romance.reason,
                name: life.cast.find((m) => m.characterId === romance.who)?.name ?? null,
                age: romance.age,
                characterAge: clock.age,
                unnamed: romance.unnamed,
              })
            : rejected === 'child_texts'
              ? (attempt === writes ? childLeftOutLine : childTextsLine)(
                  life.cast.filter((m) => childSent.includes(m.characterId)).map((m) => m.name)
                )
              : refusalLine(rejected, clock.age);
      if (rejected === 'child_texts' && attempt === writes) {
        childExtra = true;
        writes += 1;
      }
      if (rejected === 'age') {
        // Whichever order the two extras come in: three writes, one more for
        // an overshoot, one more for a fork fault. Five at the very most.
        if (attempt === writes && !overshootExtra) {
          overshootExtra = true;
          writes += 1;
        }
        overshot = true;
      }
      logRejected(sessionId, 'beat', rejected, attempt);
      continue;
    }
    if (childSent.length > 0) {
      // The last write still had one: kept, without what they sent.
      console.warn(
        JSON.stringify({ event: 'life_child_texts_dropped', sessionId, n: childSent.length })
      );
    }
    accepted = { value: withoutChildSenders(value, sender, tooYoung), meta, clock, reveals };
  }
  if (!accepted) throw new GenerationUnusableError();
  const { value, meta, clock, reveals } = accepted;

  // What it arrives on, built by the code a story's surfaces are, on the
  // life's date; and whether it is a fork (the server's call: `readFork`).
  const built = buildLifeSurfaces(value, {
    kinds,
    cast: surfaceCast,
    date: clock.date,
    age: clock.age,
    stage: clock.stage,
    groups: life.groups,
    // Down to the overdraft floor when the money bar is empty, so the bank
    // still works for someone who owes.
    spendableCents: spendableCents({ stage: clock.stage, bar: life.bars.money, balanceCents }),
    newId: randomUUID,
  });
  const { surfaces } = built;
  // A fork that was still faulty after the last write: one whose hint can't
  // be shown is kept as a fork with that option's hint dropped, so the pick
  // is still recorded; one whose options can't be used is given up on, kept
  // as an ordinary situation, and its slot is used (`forksUsed`).
  const forkRead = readFork(value.kind, fork, value.choices);
  const forkOptions = forkRead?.options ?? null;
  const forkSpent = forkRead !== null && forkOptions === null;
  if (forkRead?.fault) {
    console.warn(
      JSON.stringify({
        event: forkSpent ? 'life_fork_given_up' : 'life_fork_repaired',
        sessionId,
        reason: `fork_${forkRead.fault}`,
      })
    );
  }
  // Called a fork without being one: an ordinary situation, with no hints.
  const kind = forkOptions ? 'fork' : value.kind === 'fork' ? 'temptation' : value.kind;
  // The stage's turning point: the server's call (`landsTurningPoint`).
  const endsStage = landsTurningPoint(turning, value.endsStage);
  const marks = marksToStore({
    ...(endsStage ? { endsStage: true as const, hook: tidyHook(value.stageHook) } : {}),
    ...(final ? { last: true as const } : {}),
    ...(healthRun > 0 ? { healthRun } : {}),
    ...(dying ? { died: dying.characterId } : {}),
    ...(area ? { area } : {}),
  });

  // The same parts, in the order they'd have been written, for an app that
  // shows a beat arriving: the headline, each text, then the narrative. Sent
  // once the beat is saved, and only by the request that saved it.
  const drafts: BeatDraft[] = [];
  if (deps.onDraft && (built.kind === 'none' || built.kind === IMESSAGE_TYPE)) {
    const surfaceKind = built.kind;
    const steps: Array<Parameters<typeof asStoryFields>[0]> = [{ headline: value.headline }];
    const base = { ...steps[0], surfaceKind, clockTime: value.clockTime };
    for (let shown = 1; shown <= value.notifications.length; shown++) {
      steps.push({ ...base, notifications: value.notifications.slice(0, shown) });
    }
    steps.push({ ...base, notifications: value.notifications, narrative: value.narrative });
    let last = '';
    for (const step of steps) {
      const draft = beatDraft(asStoryFields(step, clock.date), surfaceCast);
      const key = JSON.stringify(draft);
      const empty = !draft.headline && !draft.narrative && draft.surfaces.length === 0;
      if (empty || key === last) continue;
      last = key;
      drafts.push(draft);
    }
  } else if (deps.onDraft) {
    // Any other surface arrives whole: the headline, the surface, the narrative.
    const people = new Map<string, SurfacePerson>(
      surfaceCast.map((member) => [
        member.personId,
        { id: member.personId, name: member.name, isSelf: member.isSelf },
      ])
    );
    const shown = resolveSurfaces(surfaces, people);
    const headline = value.headline.trim() || null;
    if (headline) drafts.push({ kind: null, headline, surfaces: [], narrative: null });
    drafts.push({ kind: built.kind, headline, surfaces: shown, narrative: null });
    drafts.push({ kind: built.kind, headline, surfaces: shown, narrative: value.narrative });
  }
  const firstDraftAt = drafts.length ? Date.now() : null;

  // A reply only where there is something to reply to: texts, a group chat,
  // DMs, or an email.
  const repliable = surfaces.some((surface) =>
    [IMESSAGE_TYPE, GROUP_TYPE, DM_TYPE, EMAIL_TYPE].includes(surface.type)
  );

  // How long it came out, as counts only (never the words), to see the
  // writer keeps to SHORT_RULES.
  const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
  const narrativeWords = words(value.narrative);
  if (narrativeWords > SITUATION_MAX_WORDS) {
    console.warn(
      JSON.stringify({
        event: 'life_situation_long',
        sessionId,
        narrativeWords,
        headlineWords: words(value.headline),
      })
    );
  }

  let wrote = false;
  const turn = await sessions.openTurn(
    userId,
    sessionId,
    {
      headline: value.headline.trim() || null,
      narrativeContent: value.narrative,
      life: {
        ...clock,
        kind,
        ...(forkSpent ? { forkSpent: true } : {}),
        revealsTwist: reveals,
        crises: crisis.announced,
        // Only when this beat started a group or added someone to one.
        ...(built.groups ? { groups: built.groups } : {}),
        marks,
        ...(dying ? { died: { characterId: dying.characterId } } : {}),
      },
      choices: value.choices.map((choice, i) => ({
        label: choice.label,
        description: choice.description ?? undefined,
        reply: repliable ? choice.reply?.trim() || undefined : undefined,
        // What it does in the bank or the calendar, on a beat that has one.
        act: built.acts[i] ?? undefined,
        stakes: {
          risk: choice.risk,
          leansOn: choice.leansOn,
          // Only someone in the life; anyone else it names is no one.
          involves: sender(choice.involvesCharacterId) ?? null,
          usesGift: choice.usesGift,
          // A romantic mark that says nobody it is toward is dropped: an
          // ordinary choice, which decides nothing (`romanceUnstated`).
          ...(romanceUnstated(
            {
              romance: choice.romance,
              involves: sender(choice.involvesCharacterId) ?? null,
              outsideAge: choice.romanceOutsideAge,
            },
            life.cast
          )
            ? { romance: null, romanceDropped: true }
            : { romance: choice.romance === 'none' ? null : choice.romance }),
        },
        // A fork's option: its hint, and the fact picking it makes.
        ...(forkOptions
          ? {
              ...(forkOptions[i].hint ? { hint: forkOptions[i].hint } : {}),
              fact: forkOptions[i].fact,
            }
          : {}),
      })),
      surfaces,
    },
    {
      // Only when this call wrote the turn (see `OpenTurnDeps.onCreated`).
      onCreated: async (written) => {
        wrote = true;
        await track(userId, {
          name: 'beat_played',
          properties: {
            turn_order: written.turnOrder,
            // Types only, as for a story's beat.
            surfaces: surfaces.map((s) => s.type),
            surface: built.kind,
            surface_written: value.surfaceKind,
            more_surfaces: kinds.includes(EMAIL_TYPE),
            phone_apps: kinds.includes(DM_TYPE),
            // A life has no script to run out of.
            beyond_script: false,
            started_from_event: session.startedFromEventId !== null,
            generation_ms: meta.durationMs,
            wait_ms: Date.now() - (deps.waitStartedAt ?? waitFrom),
            ...(firstDraftAt !== null
              ? { first_part_ms: firstDraftAt - (deps.waitStartedAt ?? waitFrom) }
              : {}),
            origin: 'none',
            life: true,
            ...(forkOptions ? { fork: true as const } : {}),
          },
        });
        if (guestBeat !== null) {
          await track(userId, { name: 'guest_beat_played', properties: { n: guestBeat } });
        }
        // The next stage started from its break: which, and how they went on.
        if (atBreak) {
          await track(userId, {
            name: 'stage_started',
            properties: { stage, how: deps.episodeStart ?? 'tap' },
          });
        }
        // How many only: never who.
        if (dying) await track(userId, { name: 'life_cast_died', properties: { n: 1 } });
      },
    }
  );
  if (wrote) for (const draft of drafts) deps.onDraft?.(draft);

  // Time has passed: whoever the character hasn't had a situation with for
  // years fades a little (`fade.ts`), on the life's clock. Never the beat's
  // failure: a run that fails is caught up by the next.
  if (wrote) {
    await fadeLifePeople({
      userId,
      storylineId: life.storylineId,
      startedOn: life.startedOn,
      date: clock.date,
      turnId: turn.id,
    }).catch((error) => logLifeFailure('life_fade_failed', sessionId, error));
  }

  // A stage the life has moved past is summed up once, after the response:
  // the next situations read its last lines until it is (`shapeHistory`).
  const owed = stagesOwedSummaries(life, clock.stage);
  if (wrote && owed.length && deps.later) {
    deps.later(async () => {
      for (const stage of owed) {
        await summariseStage(userId, sessionId, stage, { generator }).catch((error) =>
          logLifeFailure('life_stage_summary_failed', sessionId, error)
        );
      }
    });
  }
  return turn;
}

/** The finished stages with beats and no summary yet. */
function stagesOwedSummaries(life: LifeState, stageNow: number): number[] {
  return [...new Set(life.beats.map((beat) => beat.stage))].filter(
    (stage) => stage < stageNow && !life.summaries[String(stage)]
  );
}

/** Whether a stage is over: the life has moved past it, is at the break after it, or has ended. */
function stageFinished(life: LifeState, stage: number): boolean {
  if (stage < life.stage || life.ended) return stage <= life.stage;
  const last = life.beats.at(-1);
  return stage === life.stage && !!last?.marks.endsStage && last.answered;
}

/**
 * Writes the summary of every stage that is over and has none, one after the
 * other. Called after a turning point is answered, so the summary is written
 * at the break; the next situation catches up anything this missed.
 */
export async function summariseFinishedStages(
  userId: string,
  sessionId: string,
  deps: { generator?: Generator } = {}
): Promise<void> {
  const life = await readLife(userId, sessionId);
  if (!life) return;
  const stages = [...new Set(life.beats.map((beat) => beat.stage))].filter(
    (stage) => stageFinished(life, stage) && !life.summaries[String(stage)]
  );
  for (const stage of stages) {
    await summariseStage(userId, sessionId, stage, deps).catch((error) =>
      logLifeFailure('life_stage_summary_failed', sessionId, error)
    );
  }
}

/** How many of a finished stage's last beats its summary is written from. */
const SUMMARY_BEATS = 24;

/**
 * Writes a finished stage's summary, once: what later situations are shown in
 * place of its beats. Safe to call again: a stage already summed up is left
 * as it is, and two writers racing keep the first.
 */
export async function summariseStage(
  userId: string,
  sessionId: string,
  stage: number,
  deps: { generator?: Generator; signal?: AbortSignal } = {}
): Promise<boolean> {
  const life = await readLife(userId, sessionId);
  if (!life || life.summaries[String(stage)] || !stageFinished(life, stage)) return false;
  const ids = life.beats.filter((beat) => beat.stage === stage).slice(-SUMMARY_BEATS);
  if (ids.length === 0) return false;
  const full = new Map(
    (
      await sessionReader.listTurns(
        db,
        ids.map((beat) => beat.id)
      )
    ).map((turn) => [turn.id, turn])
  );
  const beats = ids.map((beat) => asBeat(beat, full.get(beat.id)));

  const generator = deps.generator ?? getGenerator();
  const { value } = await generator.run(
    lifeStagePrompt,
    { name: life.sheet.name, pronouns: life.sheet.pronouns, stage, beats },
    { signal: deps.signal, cacheKey: `life-stage:${sessionId}` }
  );
  const summary = value.summary.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY);
  if (!summary) return false;

  return db.transaction(async (tx) => {
    await sessionWriter.lockSession(tx, sessionId);
    const [row] = await tx
      .select({ summaries: storylineSessions.lifeSummaries })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId));
    const summaries = readSummaries(row?.summaries);
    if (summaries[String(stage)]) return false;
    await tx
      .update(storylineSessions)
      .set({ lifeSummaries: { ...summaries, [String(stage)]: summary } })
      .where(eq(storylineSessions.id, sessionId));
    return true;
  });
}

/**
 * Works out what an answered choice in a life came to, and writes it.
 *
 * The consequence step calls this for a life's turn once it holds the lease
 * (`startConsequenceAttempt`), in place of a story's consequences. The roll
 * was made when the choice was picked and is only read here. The model says
 * what happened and how the bars moved; the steps are then made to agree with
 * the roll (`fitToTier`) and held to ±5 a bar.
 *
 * One transaction, under the session's lock and the consequence claim, writes
 * the bars and their change, the beat's outcome, and any new facts; whoever
 * loses the claim writes nothing. Standings are recorded after it by the
 * winner, as a story's are. True when this call wrote the outcome.
 */
export async function workOutLifeConsequences(
  userId: string,
  turn: TurnWithChoices,
  deps: { generator?: Generator; signal?: AbortSignal; check?: LifeCheck } = {}
): Promise<boolean> {
  const life = await readLife(userId, turn.sessionId);
  if (!life) throw new NotFoundError('Session', turn.sessionId);

  const [choice] = await db
    .select({ stakes: turnChoices.stakes, roll: turnChoices.roll })
    .from(turnChoices)
    .where(eq(turnChoices.id, turn.selectedChoiceId ?? ''));
  const roll: StoredRoll | null = readRoll(choice?.roll);
  // Every answer in a life is rolled in its own transaction, so there is one.
  if (!roll) throw new NotFoundError('Roll', turn.id);
  const stakes = readStakes(choice?.stakes);

  const answered = life.beats.find((beat) => beat.id === turn.id);
  if (!answered) throw new NotFoundError('Turn', turn.id);
  // The life as it stood at this beat: nothing after it.
  const before = life.beats.filter((beat) => beat.turnOrder < answered.turnOrder);

  // What a bank surface on the beat moved (a request only if the pick paid
  // it): the money bar goes the same way (`moneyMove`).
  const picked = turn.choices.find((c) => c.id === turn.selectedChoiceId);
  const { cents: bankCents, reason: bankReason } = bankMoved(turn.surfaces, picked?.act);
  // How many people may still join: two a stage, fourteen in the life.
  const joinedThisStage = (cast: ReadonlyArray<{ joinedAtAge: number | null }>) =>
    cast.filter(
      (member) =>
        member.joinedAtAge !== null && stageForAge(member.joinedAtAge).stage === answered.stage
    ).length;
  const mayJoin = Math.max(
    0,
    Math.min(
      MAX_JOINERS_PER_STAGE - joinedThisStage([...life.cast, ...life.dead]),
      MAX_LIFE_CAST - life.cast.length
    )
  );
  // Whether this outcome is fatal: the server's decision alone
  // (`disasterIsFatal`), only for a risky choice the player picked from what
  // was offered that rolled a disaster, never before 18, never for a guest,
  // never on the life's first disaster, and never on a fork, a turning
  // point, a health crisis or a death. The writer is told and has no say.
  // Kept on the beat with the outcome (`life_marks.fatal`).
  const [owner] = await db
    .select({ isGuest: users.isGuest })
    .from(users)
    .where(eq(users.id, userId));
  const early = { age: answered.age, guest: owner?.isGuest !== false };
  const fatal =
    !answered.marks.last &&
    disasterIsFatal(
      {
        ...early,
        typed: answered.typed,
        risk: roll.risk,
        tier: roll.tier,
        disastersBefore: before.filter((beat) => beat.outcome?.tier === 'disaster').length,
        seed: roll.seed,
        situation: {
          fork: answered.kind === 'fork',
          turningPoint: answered.marks.endsStage === true,
          healthCrisis: (answered.marks.healthRun ?? 0) > 0,
          death: answered.marks.died !== undefined,
        },
      },
      lifeEndOdds.fatal
    );
  // Who died in the situation answered: stamped with the beat (`deathDue`).
  const died = life.dead.find((member) => member.characterId === answered.marks.died) ?? null;

  const generator = deps.generator ?? getGenerator();
  const check = deps.check ?? getLifeCheck();
  const tells = twistPlayTells(life.sheet);
  const vars = {
    ...varsOf({ ...life, age: answered.age, stage: answered.stage, date: answered.date }, before),
    beat: answered,
    roll: { tier: roll.tier, longShot: roll.longShot },
    mayJoin,
    ...(bankCents !== 0 ? { bankMoved: bankCents > 0 ? ('in' as const) : ('out' as const) } : {}),
    ...(fatal ? { fatal: true } : {}),
    ...(died ? { died: { name: died.name, relationship: died.relationship } } : {}),
    ...(answered.marks.last ? { last: true } : {}),
    ...(!early.guest && early.age >= 18 && (answered.marks.healthRun ?? 0) >= HEALTH_CRISES_TO_END
      ? { healthLastChance: true }
      : {}),
  };
  // Written, then checked like a beat (the twist unsaid until revealed, and
  // moderation by the age at the beat it answers), before anything is kept.
  let value: LifeConsequenceOutput | null = null;
  /** The last writing that passed moderation and only said the twist. */
  let saysTwistOnly: LifeConsequenceOutput | null = null;
  /** Why the last writing was thrown away, in words, told to the next write. */
  let refused: string | null = null;
  for (let attempt = 1; attempt <= LIFE_WRITE_ATTEMPTS && !value; attempt++) {
    const told = refused ? { ...vars, refused } : vars;
    const written = await generator.run(lifeConsequencePrompt, told, {
      signal: deps.signal,
      cacheKey: `life-consequence:${turn.sessionId}`,
    });
    const said = written.value;
    const words = [
      said.line,
      said.happinessReason,
      said.healthReason,
      said.moneyReason,
      said.reputationReason,
      ...said.standing.flatMap((update) => [update.line, update.memory]),
      ...said.facts,
      // Anyone it brings into the life: their name, what they are, who they are.
      ...(said.newPeople ?? []).flatMap((person) => [
        person.name,
        person.relationship,
        person.description,
      ]),
      // And what it says someone already in it now is.
      ...(said.castChanges ?? []).map((change) => change.relationship),
    ];
    let rejected: string | null;
    try {
      rejected = await rejectedByCheck(check, words, answered.age);
    } catch (error) {
      // Moderation is down: not this outcome's failure (`LifeCheckUnavailableError`).
      if (error instanceof UpstreamBusyError) throw new LifeCheckUnavailableError(error.retryAfter);
      throw error;
    }
    if (!rejected && !life.twistRevealed && leaksTwist(tells, words)) {
      rejected = 'twist';
      saysTwistOnly = said;
    }
    if (rejected) {
      refused = refusalLine(rejected, answered.age);
      logRejected(turn.sessionId, 'outcome', rejected, attempt);
      continue;
    }
    value = said;
  }
  // A writer that won't stop saying the twist doesn't cost the player their
  // outcome: the last such writing is kept, with the words that say it made
  // safe (`withoutTwist`). The bars and the people move as it said, and a
  // fatal outcome's line still says it was fatal.
  if (!value && saysTwistOnly) {
    value = withoutTwist(saysTwistOnly, tells, roll.tier, { fatal });
    logRejected(turn.sessionId, 'outcome', 'twist_made_safe', LIFE_WRITE_ATTEMPTS);
  }
  // Anything else (moderation's verdict every time) is a failed attempt at
  // this turn's consequences, counted like any other.
  if (!value) throw new GenerationUnusableError();
  const outcomeWritten = value;

  const fitted = fitToTier(
    {
      happiness: value.happinessStep,
      health: value.healthStep,
      money: value.moneyStep,
      reputation: value.reputationStep,
    },
    roll.tier,
    stakes.leansOn
  );
  const reasons: Record<Bar, string | null> = {
    happiness: tidyReason(value.happinessReason),
    health: tidyReason(value.healthReason),
    money: tidyReason(value.moneyReason),
    reputation: tidyReason(value.reputationReason),
  };

  // Who it reached: only people in the life, one change each, at most three.
  const resolve = idResolver(life.cast.map((member) => member.characterId));
  const proposed = value.standing
    .flatMap((update) => {
      const characterId = resolve(update.characterId);
      const member = life.cast.find((m) => m.characterId === characterId);
      return member ? [{ update, member }] : [];
    })
    .filter((u, i, all) => all.findIndex((o) => o.member.personId === u.member.personId) === i)
    .slice(0, 3);
  const shown = life.cast.map((member) => ({
    characterId: member.characterId,
    personId: member.personId,
    name: member.name,
    standing: member.standing,
    line: member.line,
    memory: member.memory,
    facts: [],
  }));
  const involved = life.cast.find((member) => member.characterId === stakes.involves);
  // The life's account as it stands, for what this outcome may take from it.
  // Read before the transaction: one life's outcomes are settled one at a time.
  const balanceCents = await tab.tabBalanceCents(userId);

  const written = await db.transaction(async (tx) => {
    // The session first, as answering and the next beat take it.
    await sessionWriter.lockSession(tx, turn.sessionId);
    // Abandoned is final in a life: a try landing late writes nothing.
    if (!(await sessionWriter.claimConsequences(tx, turn.id, { unlessAbandoned: true }))) {
      return null;
    }

    // The same lock a guest's claim into this account takes (`guests.claim.ts`).
    await lockPlayerLife(tx, userId);
    await tx
      .insert(playerLife)
      .values({
        userId,
        mood: STAT_MIDDLE,
        social: STAT_MIDDLE,
        source: 'deal',
        ...life.sheet.bars,
      })
      .onConflictDoNothing({ target: playerLife.userId });
    const [current] = await tx
      .select()
      .from(playerLife)
      .where(eq(playerLife.userId, userId))
      .for('update');
    const bars: Bars = {
      happiness: current.happiness ?? life.sheet.bars.happiness,
      health: current.health ?? life.sheet.bars.health,
      money: current.money ?? life.sheet.bars.money,
      reputation: current.reputation ?? life.sheet.bars.reputation,
    };
    // The bank and the money bar agree (`money.ts`): a bank beat's money
    // decides the step (and is its own entry); otherwise the step writes one.
    const money = moneyMove({
      stage: answered.stage,
      step: fitted.money,
      barBefore: bars.money,
      bankCents,
      balanceCents,
      // An ordinary outcome stays small, for the bank's money too.
      ...(roll.tier === 'fine' ? { maxStep: FINE_STEP } : {}),
    });
    const steps =
      bankCents !== 0 ? withBankStep(fitted, roll.tier, stakes.leansOn, money.step) : fitted;
    const { after, moved } = applyBarSteps(bars, steps);
    const anyMoved = BARS.some((bar) => moved[bar] !== 0);
    if (anyMoved) {
      // The four bars only. Mood and social, and the clock their drift runs
      // from (`settled_at`), are the story game's and are left as they are.
      await tx.update(playerLife).set(after).where(eq(playerLife.id, current.id));
      await tx.insert(playerLifeChanges).values({
        userId,
        storylineId: life.storylineId,
        sessionId: turn.sessionId,
        turnId: turn.id,
        moodDelta: 0,
        socialDelta: 0,
        moodAfter: current.mood,
        socialAfter: current.social,
        happinessDelta: moved.happiness,
        healthDelta: moved.health,
        moneyDelta: moved.money,
        reputationDelta: moved.reputation,
      });
    }

    // Standings in the same transaction (a savepoint of their own), so who
    // the outcome says moved is who really did: someone already as close as
    // anyone gets, or as far, is not named. A failure costs the standings,
    // never the outcome.
    const people: LifeOutcome['people'] = [];
    try {
      await lifeState.recordStandings(
        {
          userId,
          storylineId: life.storylineId,
          turnId: turn.id,
          shown,
          proposed: proposed.map(({ update, member }) => ({
            characterId: member.characterId,
            closeness: update.closeness,
            trust: null,
            tension: null,
            line: update.line,
            memory: update.memory,
            facts: [],
          })),
          // Whoever the beat put in front of them (texts, a group chat, a
          // DM, an email, money, an invite), and whoever the choice turned on.
          seen: [...peopleOn(turn.surfaces), ...(involved ? [involved.personId] : [])],
          onMoved: (personId, delta) =>
            people.push({ personId, moved: delta > 0 ? 'closer' : 'further' }),
        },
        tx as unknown as typeof db
      );
    } catch (error) {
      people.length = 0;
      logLifeFailure('life_standings_failed', turn.sessionId, error);
    }

    // Who time lowered on the jump into this situation, for the first time
    // since they were last seen (`driftSaidOn`): read before anyone is marked
    // seen below. Said on this outcome only.
    const fadedNow = await driftSaidOn(tx, {
      userId,
      storylineId: life.storylineId,
      sessionId: turn.sessionId,
      startedOn: life.startedOn,
      turnId: turn.id,
    }).catch((error) => {
      logLifeFailure('life_drift_said_failed', turn.sessionId, error);
      return [] as string[];
    });
    // Seen on the life's date: their fading starts again from here.
    const seenIds = new Set([
      ...peopleOn(turn.surfaces),
      ...(involved ? [involved.personId] : []),
      // Everyone the outcome is about, moved or not.
      ...proposed.map(({ member }) => member.personId),
    ]);
    await markSeenInLife(tx, {
      userId,
      date: answered.date,
      people: life.cast
        .filter((member) => seenIds.has(member.personId))
        .map((member) => ({ personId: member.personId, relationship: member.relationship })),
    });

    // Anyone the outcome brought into the life (`admitJoiners`): counted
    // again under the lock, so two outcomes can't both fill the last place.
    const castNow = await tx
      .select({
        name: persons.name,
        joinedAtAge: characters.joinedAtAge,
        diedAtAge: characters.diedAtAge,
      })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(and(eq(characters.storylineId, life.storylineId), eq(persons.isSelf, false)));
    const joiners = life.self
      ? admitJoiners(outcomeWritten.newPeople ?? [], {
          names: [life.sheet.name, ...castNow.map((member) => member.name)],
          // Room is for the living: someone who has died keeps their name, not a place.
          castSize: castNow.filter((member) => member.diedAtAge === null).length,
          joinedThisStage: joinedThisStage(castNow),
          characterAge: answered.age,
        })
      : [];
    const joined: LifeOutcome['joined'] = [];
    for (const joiner of joiners) {
      const personId = await addToCast(tx, {
        userId,
        storylineId: life.storylineId,
        selfPersonId: life.self!.personId,
        joiner,
        age: answered.age,
        date: answered.date,
      });
      joined.push({ personId, relationship: joiner.relationship });
    }

    // Someone already in the life who became the character's partner, or
    // stopped being it (`kindChange`): friend, work or other to partner, and
    // partner to other. Never a child or family, never across 18, and what
    // they are now is kept in the relationship's words.
    const changed = new Set<string>();
    /** Who became the partner or an ex, for the result to say once. */
    const changedNow: LifeOutcome['changed'] = [];
    for (const change of outcomeWritten.castChanges ?? []) {
      const member = life.cast.find((m) => m.characterId === resolve(change.characterId));
      if (!member || !life.self || changed.has(member.characterId)) continue;
      const kind = kindChange(member.kind, change.kind);
      const relationship = change.relationship.replace(/\s+/g, ' ').trim().toLowerCase();
      if (!kind || !relationship || relationship.length > JOINER_LIMITS.relationship) continue;
      if (/[\r\n]/.test(change.relationship)) continue;
      // The words have to agree with the kind they are given.
      if (correctedKind(kind, relationship, member.bornAtAge) !== kind) continue;
      if (
        kind === 'partner' &&
        romanceRefusal({
          choices: [{ romance: 'men', involves: member.characterId }],
          cast: life.cast,
          characterAge: answered.age,
        })
      ) {
        continue;
      }
      changed.add(member.characterId);
      changedNow.push({
        personId: member.personId,
        kind: kind === 'partner' ? 'partner' : 'ex',
        relationship,
      });
      await tx
        .update(characters)
        .set({ lifeKind: kind })
        .where(eq(characters.id, member.characterId));
      const [a, b] = [life.self.personId, member.personId].sort();
      await tx
        .update(personRelationships)
        .set({ relationshipType: relationship })
        .where(
          and(
            eq(personRelationships.userId, userId),
            eq(personRelationships.personAId, a),
            eq(personRelationships.personBId, b)
          )
        );
    }

    // Whether the life ends here: of old age when this was its last
    // situation, or early by one of the two causes (`earlyEnd`).
    const ended: LifeEndReason | null = answered.marks.last
      ? 'old_age'
      : earlyEnd({
          ...early,
          fatal,
          healthCrisisRun: answered.marks.healthRun ?? 0,
          healthCells: statCells(after.health),
        });
    const outcome: LifeOutcome = {
      ended,
      died: died
        ? [
            {
              personId: died.personId,
              relationship: died.relationship,
              bornYear: bornYear(life.startedOn, died.bornAtAge),
              diedYear: Number((died.diedOn ?? answered.date).slice(0, 4)),
            },
          ]
        : [],
      joined,
      moneyCents: money.entryCents,
      debtCleared: bankCents !== 0 && money.clearsDebt,
      tier: roll.tier,
      line: tidyLine(outcomeWritten.line),
      // A debit written with the money bar already empty moved no bar: it is
      // kept with a zero step and its reason, so the result still says money
      // went down (`lifeResult`) and agrees with the bank.
      bars: BARS.filter(
        (bar) => moved[bar] !== 0 || (bar === 'money' && (money.entryCents ?? 0) < 0)
      ).map((bar) => ({
        bar,
        delta: moved[bar],
        // On a bank beat the money's reason is the bank's, not the writer's.
        reason: bar === 'money' && bankReason ? bankReason : reasons[bar],
      })),
      people,
      // Time's doing, never a choice's: nobody this outcome moved itself, and
      // nobody the situation put in front of the character.
      drifted: fadedNow.filter(
        (personId) => !seenIds.has(personId) && !people.some((p) => p.personId === personId)
      ),
      changed: changedNow,
      // Who was in this situation: the record of who has been met on screen.
      seen: life.cast
        .filter((member) => seenIds.has(member.personId))
        .map((member) => member.personId),
      // What kind of money the entry was: the writer's pick, for an entry
      // this outcome wrote (a bank beat's entry follows its surface).
      moneyCategory: money.entryCents ? tabCategory(outcomeWritten.moneyCategory) : null,
      // A bar this took to nothing on screen: what the next crisis is about.
      empties: BARS.filter((bar) => statCells(bars[bar]) > 0 && statCells(after[bar]) === 0),
    };
    await tx
      .update(storyTurns)
      .set({
        outcome,
        // The server's decision, kept where it can be read back afterwards.
        ...(fatal ? { lifeMarks: marksToStore({ ...answered.marks, fatal: true }) } : {}),
      })
      .where(eq(storyTurns.id, turn.id));

    // Facts and who they're into are read again under the lock, so two
    // outcomes settling in turn each add to the other's.
    const [now] = await tx
      .select({ facts: storylineSessions.lifeFacts })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, turn.sessionId));
    const facts = addFacts(readFacts(now?.facts), outcomeWritten.facts, answered.age);
    // Who they are into is never set here: only a picked choice decides it
    // (`decideInto`, at the answer).
    await tx
      .update(storylineSessions)
      .set({ lifeFacts: facts })
      .where(eq(storylineSessions.id, turn.sessionId));
    // The life ends with this outcome, in the same transaction: the beat
    // becomes its ending turn, and how it ended is kept with the bars as
    // they stood (the next life's deal overwrites them).
    const endedNow = ended
      ? await sessionWriter.endLife(
          tx,
          turn.sessionId,
          turn.id,
          lifeEndOf({ reason: ended, beat: answered, bars: after })
        )
      : false;
    return { moved, joined: joined.length, ended: endedNow ? ended : null };
  });
  if (!written) return false;

  // A stage ended: its turning point's outcome is in. Which and how long.
  if (answered.marks.endsStage) {
    await track(userId, {
      name: 'stage_ended',
      properties: {
        stage: answered.stage,
        situations: life.beats.filter((beat) => beat.stage === answered.stage).length,
      },
    });
  }
  if (written.ended) {
    await track(userId, {
      name: 'life_ended',
      properties: {
        reason: written.ended,
        age: answered.age,
        stage: answered.stage,
        situations: life.beats.length,
      },
    });
  }

  // How many only: never who.
  if (written.joined > 0) {
    await track(userId, { name: 'life_person_joined', properties: { n: written.joined } });
  }

  for (const bar of BARS) {
    if (written.moved[bar] === 0) continue;
    // The bar and which way: never by how much, and nothing of the story.
    await track(userId, {
      name: 'stat_moved',
      properties: { bar, direction: written.moved[bar] > 0 ? 'up' : 'down' },
    });
  }
  return true;
}

/**
 * How often a disaster the rules allow to be fatal is (`disasterIsFatal`).
 * The constant, held where a test can turn it to certain or never.
 */
export const lifeEndOdds = { fatal: FATAL_CHANCE };

/** How a life ended, as kept on its session (`life_end`). */
function lifeEndOf(input: {
  reason: LifeEndReason;
  beat: { age: number; stage: number; date: string };
  bars: Bars;
}): LifeEnd {
  return {
    reason: input.reason,
    phrase: END_PHRASES[input.reason],
    age: input.beat.age,
    stage: input.beat.stage,
    date: input.beat.date,
    bars: input.bars,
  };
}

/**
 * The age this life ends at of old age: read, or rolled now and kept
 * (`rollFinalAge`). Rolled once, as the last stage starts, from the health
 * bar as it stands then: that is the health the character grows old with, as
 * against the health they were dealt at 16. Two requests racing keep the first.
 */
async function finalAgeOf(life: LifeState): Promise<number> {
  if (life.finalAge !== null) return life.finalAge;
  await db
    .update(storylineSessions)
    .set({ lifeFinalAge: rollFinalAge(life.bars.health, newSeed()) })
    .where(and(eq(storylineSessions.id, life.sessionId), isNull(storylineSessions.lifeFinalAge)));
  const [row] = await db
    .select({ finalAge: storylineSessions.lifeFinalAge })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, life.sessionId));
  return row!.finalAge!;
}

/**
 * Where a life stands between two situations, read lightly: whether it has
 * ended, whether its last situation (of old age) has been answered, and
 * whether it is at a stage break (its stage's turning point answered, the
 * next stage not begun). Null when the session is no life.
 */
export async function lifeTail(
  sessionId: string
): Promise<{ ended: boolean; lastAnswered: boolean; atBreak: boolean } | null> {
  const [session] = await db
    .select({ stage: storylineSessions.stage, endedAt: storylineSessions.endedAt })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  if (!session || session.stage === null) return null;
  const [latest] = await db
    .select({
      marks: storyTurns.lifeMarks,
      age: storyTurns.age,
      selectedChoiceId: storyTurns.selectedChoiceId,
    })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, sessionId), isNull(storyTurns.setAsideAt)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  const marks = readMarks(latest?.marks);
  const answered = !!latest && latest.selectedChoiceId !== null;
  return {
    ended: session.endedAt !== null,
    lastAnswered: answered && marks.last === true,
    atBreak: stageBreakDue({
      ended: session.endedAt !== null,
      sessionStage: session.stage,
      last: latest ? { endsStage: marks.endsStage === true, answered, age: latest.age } : null,
    }),
  };
}

/**
 * Ends a life whose last situation was answered but whose outcome was given
 * up on (its attempts ran out): the life still ends, of old age, with the
 * bars as they stand. True when the session is ended (now or already).
 */
export async function finishLifeIfDue(userId: string, sessionId: string): Promise<boolean> {
  const life = await readLife(userId, sessionId);
  if (!life) return false;
  if (life.ended) return true;
  const last = life.beats.at(-1);
  if (!last?.marks.last || !last.answered) return false;
  if (!(await sessionReader.turnHasAbandonedConsequences(db, last.id))) return false;
  const ended = await db.transaction(async (tx) => {
    await sessionWriter.lockSession(tx, sessionId);
    return sessionWriter.endLife(
      tx,
      sessionId,
      last.id,
      lifeEndOf({ reason: 'old_age', beat: last, bars: life.bars })
    );
  });
  if (ended) {
    await track(userId, {
      name: 'life_ended',
      properties: {
        reason: 'old_age',
        age: last.age,
        stage: last.stage,
        situations: life.beats.length,
      },
    });
  }
  return true;
}

/**
 * Someone new in the life: a person of the player's, what they are to "you",
 * cast in this life from the age they joined, starting where that kind of
 * relationship starts (`baselineFor`) and seen on the day they joined. The
 * same rows a dealt cast member has (`writeLife`), so they text, are shown in
 * the cast and standings, and go with the life when it is deleted.
 */
async function addToCast(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: {
    userId: string;
    storylineId: string;
    selfPersonId: string;
    joiner: Joiner;
    age: number;
    date: string;
  }
): Promise<string> {
  const { joiner } = input;
  const [person] = await tx
    .insert(persons)
    .values({ userId: input.userId, name: joiner.name, pronouns: joiner.pronouns })
    .returning({ id: persons.id });
  const [a, b] = [input.selfPersonId, person.id].sort();
  await tx.insert(personRelationships).values({
    userId: input.userId,
    personAId: a,
    personBId: b,
    relationshipType: joiner.relationship,
  });
  const [character] = await tx
    .insert(characters)
    .values({
      storylineId: input.storylineId,
      personId: person.id,
      role: 'supporting',
      description: joiner.description,
      joinedAtAge: input.age,
      lifeKind: joiner.kind,
      bornAtAge: joiner.bornAtAge,
    })
    .returning({ id: characters.id });
  // Met, as the dealt cast is: in the life's one beat of canon. It is what
  // the cast the app reads, and the phone's threads, take "met" from.
  const [opening] = await tx
    .select({ id: events.id })
    .from(events)
    .where(eq(events.storylineId, input.storylineId))
    .orderBy(asc(events.narrativeOrder))
    .limit(1);
  if (opening) {
    await tx
      .insert(eventParticipants)
      .values({ eventId: opening.id, characterId: character.id })
      .onConflictDoNothing();
  }
  await tx.insert(personStandings).values({
    userId: input.userId,
    personId: person.id,
    ...baselineFor(joiner.relationship),
    lifeSeenOn: input.date,
  });
  return person.id;
}

/**
 * Why a writing was thrown away, in words the next write can act on: which
 * rule it broke. Ours: never a word of what was written.
 */
function refusalLine(reason: string, age: number): string {
  if (reason === 'twist') {
    return 'it stated or gave away the twist before it may come out. Leave the twist unsaid in every field: no word of it, and nothing that points at it.';
  }
  if (reason.startsWith('moderation:')) {
    const category = reason.slice('moderation:'.length);
    return `it failed the content check for a character who is ${age} (${category}). Write the same moment within what is allowed at ${age}.`;
  }
  return 'it broke a rule of this game. Write it again within the rules above.';
}

/**
 * Why moderation rejects these words at this age, or null. One call for the
 * whole piece. A check that can't run throws (`UpstreamBusyError`): nothing a
 * life writes is kept unchecked.
 */
export async function rejectedByCheck(
  check: LifeCheck,
  words: ReadonlyArray<string | null | undefined>,
  age: number
): Promise<string | null> {
  const text = words.filter((word): word is string => !!word?.trim()).join('\n');
  if (!text) return null;
  const reason = lifeContentRejection(await check(text), age);
  return reason ? `moderation:${reason}` : null;
}

/** A writing thrown away: which kind, why (a category name or `twist`), and which try. Never a word of it. */
function logRejected(
  sessionId: string,
  what: 'beat' | 'outcome',
  reason: string,
  attempt: number
): void {
  console.warn(
    JSON.stringify({ event: 'life_writing_rejected', sessionId, what, reason, attempt })
  );
}

/** Ids and codes only: an error can echo the prompt, which holds the life. */
function logLifeFailure(event: string, sessionId: string, error: unknown): void {
  console.warn(JSON.stringify({ event, sessionId, as: failureCode(error) }));
}

/**
 * What an answered choice in a life came to, as the app is told it, or null
 * while its consequences aren't in. Read from what is stored, so asking again
 * says the same thing.
 */
export async function lifeResultOf(turnId: string): Promise<LifeResult | null> {
  const [row] = await db
    .select({ outcome: storyTurns.outcome })
    .from(storyTurns)
    .where(eq(storyTurns.id, turnId));
  const outcome = readOutcome(row?.outcome);
  if (!outcome) return null;
  const ids = outcomePersonIds(outcome);
  const people = ids.length
    ? await db
        .select({ id: persons.id, name: persons.name, isSelf: persons.isSelf })
        .from(persons)
        .where(inArray(persons.id, ids))
    : [];
  return lifeResult(outcome, new Map(people.map((person) => [person.id, person])));
}
