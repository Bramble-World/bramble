import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  personRelationships,
  persons,
  personStandings,
  playerLife,
  playerLifeChanges,
  storylines,
  storylineSessions,
  storyTurns,
  turnChoices,
} from '@/db/schema/tables';
import { getGenerator, type Generator } from '@/lib/ai';
import { runOnceMore } from '@/lib/ai/once-more';
import type { DeepPartial } from '@/lib/ai/prompt';
import {
  lifeConsequencePrompt,
  lifeStagePrompt,
  lifeTurnPrompt,
  type LifeCastMember,
  type LifeConsequenceOutput,
  type LifeTurnOutput,
  type LifeVars,
} from '@/lib/ai/prompts/life-play.prompt';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import type { TurnOutput } from '@/lib/ai/prompts/turn.prompt';
import { track } from '@/lib/analytics/analytics';
import { advanceClock, ageAsked, dateLabelOf, latestStamp } from '@/lib/life/clock';
import {
  crisisDue,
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
  FULL_BEATS,
  MAX_SUMMARY,
  addFacts,
  applyBarSteps,
  fitToTier,
  leastJumpMonths,
  lifeResult,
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
import { failureCode } from '@/lib/life/shown';
import { stageForAge } from '@/lib/life/stages';
import { baselineFor } from '@/lib/life/standing';
import { STAT_MIDDLE, statCells } from '@/lib/life/your-life';
import { surfacesFromModel, type SurfaceKind } from '@/lib/surfaces';
import {
  GenerationInProgressError,
  GenerationUnusableError,
  NotFoundError,
  UpstreamBusyError,
} from '@/lib/utils/errors';
import { beatDraft, type BeatDraft } from '../generation/beat-draft';
import { assertMayPlay } from '../sessions/energy.service';
import * as sessionReader from '../sessions/sessions.reader';
import * as sessions from '../sessions/sessions.service';
import type { PublicSession, TurnWithChoices } from '../sessions/sessions.types';
import * as sessionWriter from '../sessions/sessions.writer';
import * as lifeState from './life.service';
import { lockPlayerLife } from './your-life.service';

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
};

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
type CastMember = LifeCastMember & { personId: string };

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
  /** Everyone but the character. */
  cast: CastMember[];
  /** The character's own id in the cast, for surfaces. */
  self: { id: string; personId: string } | null;
  /** Every beat so far, oldest first; only the latest carry their texts and choices. */
  beats: Array<LifeBeat & { id: string }>;
};

/** How many of the latest beats are read with their texts and choices. */
const BEATS_IN_FULL = FULL_BEATS + 1;

/** The life on this session, or null when it isn't one (or isn't theirs). */
async function readLife(userId: string, sessionId: string): Promise<LifeState | null> {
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
    cast: others.map((p) => {
      const relationship = relationshipOf(p.personId);
      return {
        characterId: p.characterId,
        personId: p.personId,
        name: p.name,
        pronouns:
          p.pronouns === 'she' || p.pronouns === 'he' || p.pronouns === 'they' ? p.pronouns : null,
        relationship,
        description: p.description,
        standing:
          p.closeness !== null && p.trust !== null && p.tension !== null
            ? { closeness: p.closeness, trust: p.trust, tension: p.tension }
            : baselineFor(relationship),
        line: p.line,
        memory: p.memory,
      };
    }),
    self: self ? { id: self.characterId, personId: self.personId } : null,
    beats: light.flatMap((turn) => {
      // Only a life's own beats: each carries its age and date.
      if (turn.age === null || !turn.date) return [];
      const line = readOutcome(turn.outcome)?.line ?? null;
      return [asBeat({ ...turn, age: turn.age, date: turn.date, line }, fullById.get(turn.id))];
    }),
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
  const texts = (full?.surfaces ?? []).flatMap((surface) =>
    surface.type === 'imessage_notifications'
      ? [...surface.notifications].reverse().map((n) => `${n.sender.name}: ${n.text}`)
      : []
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
    choices: offered.map((choice) => choice.label),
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
    cast: life.cast,
    facts: life.facts,
    into: life.into,
    startedOn: life.startedOn,
    twistRevealed: life.twistRevealed,
    history: shapeHistory(beats, life.stage, life.summaries),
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
  const { guestBeat } = await assertMayPlay(userId);

  const life = await readLife(userId, sessionId);
  if (!life) throw new NotFoundError('Session', sessionId);

  // Never while an earlier choice is owed its outcome: what it came to is
  // this situation's starting point. `advanceLife` settles before it gets
  // here; anything still owed means another request is settling it now.
  if ((await sessionReader.findTurnsOwedConsequences(db, sessionId)).length > 0) {
    throw new GenerationInProgressError();
  }

  const inStage = life.beats.filter((beat) => beat.stage === life.stage);
  const order = (life.beats.at(-1)?.turnOrder ?? 0) + 1;
  // A crisis is said once per emptying, not on every beat a bar stays empty.
  const crisis = crisisDue(life.bars, life.crises, order);
  const mayReveal = !life.twistRevealed && mayRevealTwist(life.stage, inStage.length + 1);
  // The latest it can come out: this situation is told it must reveal it, and
  // the reveal is stamped with it whatever the writer does.
  const mustReveal = !life.twistRevealed && twistRevealDue(life.stage, inStage.length + 1);
  const first = life.beats.length === 0;
  const least = leastJumpMonths(life.stage, inStage.length + 1);
  const vars = {
    ...varsOf(life),
    decision: {
      inStage: inStage.length + 1,
      luckInStage: inStage.filter((beat) => beat.kind === 'luck').length,
      mayReveal: mayReveal || mustReveal,
      mustReveal,
      // What the beat can be stamped with, so the writer needn't work it out.
      latest: first ? { date: life.date, age: life.age } : latestStamp(life, life.stage, least),
    },
    crisis: crisis.due,
  };
  /** Where the clock stands once this much has passed. Nothing passes before the first beat. */
  const clockAfter = (amount: number, unit: LifeTurnOutput['sinceUnit']) =>
    advanceClock(life, { amount: first ? 0 : amount, unit }, life.stage, first ? 0 : least);

  const sender = idResolver(life.cast.map((member) => member.characterId));
  const surfaceCast = [
    ...life.cast.map((member) => ({
      id: member.characterId,
      personId: member.personId,
      name: member.name,
      isSelf: false,
    })),
    ...(life.self ? [{ ...life.self, name: life.sheet.name, isSelf: true }] : []),
  ];
  /** The writer's fields as a story beat's, so a life's texts are built by the same code. */
  const asStoryFields = (
    written: DeepPartial<LifeTurnOutput>,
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
  for (let attempt = 1; attempt <= LIFE_WRITE_ATTEMPTS && !accepted; attempt++) {
    const { value, meta } = await runOnceMore(
      () => generator.run(lifeTurnPrompt, vars, options),
      deps.signal
    );
    const clock = clockAfter(value.sinceAmount, value.sinceUnit);
    const words = [
      value.headline,
      value.narrative,
      ...value.notifications.map((n) => n.text),
      ...value.choices.flatMap((choice) => [choice.label, choice.description, choice.reply]),
    ];
    // The reveal: due now (stamped whatever was written), or the writer's
    // mark where the server said it may, and only on a beat that does say the
    // twist. A mark on a hint is no reveal, and the guard still applies to it.
    const reveals = mustReveal || (value.revealsTwist && mayReveal && leaksTwist(tells, words));
    // Written for an adult, stamped a minor: the writer asked for a jump that
    // reaches 18 and the cap held the clock under it.
    const outran =
      !first &&
      jumpOutranAdulthood(
        ageAsked(life, { amount: value.sinceAmount, unit: value.sinceUnit }),
        clock.age
      );
    const rejected = outran
      ? 'age'
      : !life.twistRevealed && !reveals && leaksTwist(tells, words)
        ? 'twist'
        : // By the age the beat is stamped with, after its jump.
          await rejectedByCheck(check, words, clock.age);
    if (rejected) {
      logRejected(sessionId, 'beat', rejected, attempt);
      continue;
    }
    accepted = { value, meta, clock, reveals };
  }
  if (!accepted) throw new GenerationUnusableError();
  const { value, meta, clock, reveals } = accepted;

  // The same parts, in the order they'd have been written, for an app that
  // shows a beat arriving: the headline, each text, then the narrative. Sent
  // once the beat is saved, and only by the request that saved it.
  const drafts: BeatDraft[] = [];
  if (deps.onDraft) {
    const steps: Array<DeepPartial<LifeTurnOutput>> = [{ headline: value.headline }];
    const base = { ...steps[0], surfaceKind: value.surfaceKind, clockTime: value.clockTime };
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
  }
  const firstDraftAt = drafts.length ? Date.now() : null;

  const surfaces = surfacesFromModel(
    {
      surfaceKind: value.surfaceKind,
      clockTime: value.clockTime,
      dateLabel: dateLabelOf(clock.date),
      notifications: value.notifications.map((n) => ({
        ...n,
        senderCharacterId: sender(n.senderCharacterId) ?? '',
      })),
    },
    surfaceCast
  );
  const arrivedAsTexts = surfaces.length > 0;

  let wrote = false;
  const turn = await sessions.openTurn(
    userId,
    sessionId,
    {
      headline: value.headline.trim() || null,
      narrativeContent: value.narrative,
      life: { ...clock, kind: value.kind, revealsTwist: reveals, crises: crisis.announced },
      choices: value.choices.map((choice) => ({
        label: choice.label,
        description: choice.description ?? undefined,
        // A reply only where there are texts to reply to.
        reply: arrivedAsTexts ? choice.reply?.trim() || undefined : undefined,
        stakes: {
          risk: choice.risk,
          leansOn: choice.leansOn,
          // Only someone in the life; anyone else it names is no one.
          involves: sender(choice.involvesCharacterId) ?? null,
          usesGift: choice.usesGift,
          romance: choice.romance === 'none' ? null : choice.romance,
        },
      })),
      surfaces,
    },
    {
      // Only when this call wrote the turn (see `OpenTurnDeps.onCreated`).
      onCreated: async (written) => {
        wrote = true;
        const surface = (surfaces[0]?.type ?? 'none') as SurfaceKind;
        await track(userId, {
          name: 'beat_played',
          properties: {
            turn_order: written.turnOrder,
            // Types only, as for a story's beat.
            surfaces: surfaces.map((s) => s.type),
            surface,
            surface_written: value.surfaceKind,
            more_surfaces: false,
            phone_apps: false,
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
          },
        });
        if (guestBeat !== null) {
          await track(userId, { name: 'guest_beat_played', properties: { n: guestBeat } });
        }
      },
    }
  );
  if (wrote) for (const draft of drafts) deps.onDraft?.(draft);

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
  if (!life || life.summaries[String(stage)] || stage >= life.stage) return false;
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

  const generator = deps.generator ?? getGenerator();
  const check = deps.check ?? getLifeCheck();
  const tells = twistPlayTells(life.sheet);
  const vars = {
    ...varsOf({ ...life, age: answered.age, stage: answered.stage, date: answered.date }, before),
    beat: answered,
    roll: { tier: roll.tier, longShot: roll.longShot },
  };
  // Written, then checked like a beat (the twist unsaid until revealed, and
  // moderation by the age at the beat it answers), before anything is kept.
  let value: LifeConsequenceOutput | null = null;
  /** The last writing that passed moderation and only said the twist. */
  let saysTwistOnly: LifeConsequenceOutput | null = null;
  for (let attempt = 1; attempt <= LIFE_WRITE_ATTEMPTS && !value; attempt++) {
    const written = await generator.run(lifeConsequencePrompt, vars, {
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
      logRejected(turn.sessionId, 'outcome', rejected, attempt);
      continue;
    }
    value = said;
  }
  // A writer that won't stop saying the twist doesn't cost the player their
  // outcome: the last such writing is kept, with the words that say it made
  // safe (`withoutTwist`). The bars and the people move as it said.
  if (!value && saysTwistOnly) {
    value = withoutTwist(saysTwistOnly, tells, roll.tier);
    logRejected(turn.sessionId, 'outcome', 'twist_made_safe', LIFE_WRITE_ATTEMPTS);
  }
  // Anything else (moderation's verdict every time) is a failed attempt at
  // this turn's consequences, counted like any other.
  if (!value) throw new GenerationUnusableError();
  const outcomeWritten = value;

  const steps = fitToTier(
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
          // Whoever texted in the beat, and whoever the choice turned on.
          seen: [
            ...turn.surfaces.flatMap((surface) =>
              surface.type === 'imessage_notifications'
                ? surface.notifications.map((n) => n.sender.id)
                : []
            ),
            ...(involved ? [involved.personId] : []),
          ],
          onMoved: (personId, delta) =>
            people.push({ personId, moved: delta > 0 ? 'closer' : 'further' }),
        },
        tx as unknown as typeof db
      );
    } catch (error) {
      people.length = 0;
      logLifeFailure('life_standings_failed', turn.sessionId, error);
    }

    const outcome: LifeOutcome = {
      tier: roll.tier,
      line: tidyLine(outcomeWritten.line),
      bars: BARS.filter((bar) => moved[bar] !== 0).map((bar) => ({
        bar,
        delta: moved[bar],
        reason: reasons[bar],
      })),
      people,
      // A bar this took to nothing on screen: what the next crisis is about.
      empties: BARS.filter((bar) => statCells(bars[bar]) > 0 && statCells(after[bar]) === 0),
    };
    await tx.update(storyTurns).set({ outcome }).where(eq(storyTurns.id, turn.id));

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
    return { moved };
  });
  if (!written) return false;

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
 * Why moderation rejects these words at this age, or null. One call for the
 * whole piece. A check that can't run throws (`UpstreamBusyError`): nothing a
 * life writes is kept unchecked.
 */
async function rejectedByCheck(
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
  const ids = outcome.people.map((p) => p.personId);
  const people = ids.length
    ? await db
        .select({ id: persons.id, name: persons.name, isSelf: persons.isSelf })
        .from(persons)
        .where(inArray(persons.id, ids))
    : [];
  return lifeResult(outcome, new Map(people.map((person) => [person.id, person])));
}
