import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '@/index';
import { storylines, storylineSessions, storyTurns, turnChoices } from '@/db/schema/tables';
import type { Generator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { runOnceMore } from '@/lib/ai/once-more';
import {
  lifeEndingPrompt,
  type LifeEndingOutput,
  type LifeEndingVars,
} from '@/lib/ai/prompts/life-ending.prompt';
import { track } from '@/lib/analytics/analytics';
import type { StoredEnding } from '@/lib/endings/ending';
import { BARS, type Bars } from '@/lib/life/deal/types';
import { readLifeSheet, type LifeSheet } from '@/lib/life/deal/sheet';
import {
  ENDING_LIMITS,
  closestOf,
  endingCandidates,
  endingChoices,
  readLifeEnd,
  readLifeEnding,
  type LifeEnd,
  type LifeEnding,
} from '@/lib/life/ending';
import { leaksTwist } from '@/lib/life/guard';
import { stageBreakOf, type RecapBeat, type StageBreak } from '@/lib/life/stage-end';
import { LAST_STAGE } from '@/lib/life/stages';
import { twistPlayTells } from '@/lib/life/twist-play-tells';
import { getLifeCheck, type LifeCheck } from '@/lib/onboarding/safety';
import { GenerationUnusableError, NotFoundError } from '@/lib/utils/errors';
import { LIFE_WRITE_ATTEMPTS, readLife, rejectedByCheck, type ReadBeat } from './play.service';

/**
 * The end of a life and what is read of it (the life game, unit B3): the
 * stage break, the ending page and its writer, and past lives.
 *
 * The page is written through the story ending's own machinery
 * (`writeEnding`, endings/ending.service.ts): the same claim, lease, attempts
 * and status, so a life's ending is retried by reads and by the ending sweep
 * exactly as a story's is. Only the writer differs: `writeEnding` hands a
 * life's session here, and the story ending prompt is never run on a life.
 */

/** One model call's deadline, as the story ending's. */
const LIFE_ENDING_DEADLINE_MS = 50_000;

/** Each answered beat's picked choice, as its button said it: null for a typed reply. */
async function pickedLabels(sessionId: string): Promise<Map<string, string | null>> {
  const rows = await db
    .select({ turnId: storyTurns.id, label: turnChoices.label, typed: turnChoices.typed })
    .from(storyTurns)
    .innerJoin(turnChoices, eq(turnChoices.id, storyTurns.selectedChoiceId))
    .where(and(eq(storyTurns.sessionId, sessionId), isNull(storyTurns.setAsideAt)));
  return new Map(rows.map((row) => [row.turnId, row.typed ? null : row.label.trim() || null]));
}

/** Beats as a recap weighs them: only the answered. */
function recapBeats(
  beats: readonly ReadBeat[],
  labels: ReadonlyMap<string, string | null>
): RecapBeat[] {
  return beats
    .filter((beat) => beat.answered)
    .map((beat) => ({
      turnId: beat.id,
      age: beat.age,
      label: labels.get(beat.id)?.toLowerCase() ?? null,
      line: beat.outcome?.line ?? null,
      tier: beat.outcome?.tier ?? null,
      fork: beat.kind === 'fork',
      steps: Object.fromEntries((beat.outcome?.bars ?? []).map(({ bar, delta }) => [bar, delta])),
    }));
}

/**
 * The stage break this life is at, or null: its latest beat is a stage's
 * turning point and has been answered, and the next stage hasn't started.
 * Read from what is stored, so asking again says the same.
 */
export async function stageBreakFor(userId: string, sessionId: string): Promise<StageBreak | null> {
  const life = await readLife(userId, sessionId);
  const last = life?.beats.at(-1);
  if (!life || life.ended || !last?.marks.endsStage || !last.answered) return null;
  if (last.stage !== life.stage || life.stage >= LAST_STAGE) return null;
  const labels = await pickedLabels(sessionId);
  return stageBreakOf({
    stage: life.stage,
    hook: last.marks.hook ?? null,
    beats: recapBeats(
      life.beats.filter((beat) => beat.stage === life.stage),
      labels
    ),
  });
}

/** A life that has ended, as its routes read it. */
export type EndedLife = {
  sessionId: string;
  storylineId: string;
  sheet: LifeSheet;
  end: LifeEnd;
  /** The page, once written. */
  ending: LifeEnding | null;
  twistRevealed: boolean;
  endedAt: Date;
};

const endedColumns = {
  sessionId: storylineSessions.id,
  storylineId: storylineSessions.storylineId,
  sheet: storylines.lifeSheet,
  end: storylineSessions.lifeEnd,
  ending: storylineSessions.lifeEnding,
  twistRevealedAt: storylineSessions.twistRevealedAt,
  endedAt: storylineSessions.endedAt,
};

function asEndedLife(row: {
  sessionId: string;
  storylineId: string;
  sheet: unknown;
  end: unknown;
  ending: unknown;
  twistRevealedAt: Date | null;
  endedAt: Date | null;
}): EndedLife | null {
  const sheet = readLifeSheet(row.sheet);
  const end = readLifeEnd(row.end);
  if (!sheet || !end || !row.endedAt) return null;
  return {
    sessionId: row.sessionId,
    storylineId: row.storylineId,
    sheet,
    end,
    ending: readLifeEnding(row.ending),
    twistRevealed: row.twistRevealedAt !== null,
    endedAt: new Date(row.endedAt),
  };
}

/** This player's ended life on this session, or null when it isn't one. */
export async function endedLifeOf(userId: string, sessionId: string): Promise<EndedLife | null> {
  const [row] = await db
    .select(endedColumns)
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        eq(storylineSessions.userId, userId),
        isNotNull(storylineSessions.endedAt),
        isNotNull(storylineSessions.stage)
      )
    );
  return row ? asEndedLife(row) : null;
}

/** Every life this player has finished, newest first. Kept for as long as the account is. */
export async function pastLives(userId: string): Promise<EndedLife[]> {
  const rows = await db
    .select(endedColumns)
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylineSessions.endedAt),
        isNotNull(storylineSessions.stage),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(desc(storylineSessions.endedAt));
  return rows.flatMap((row) => asEndedLife(row) ?? []);
}

/** A line of the page, held to its length: cut, never thrown away. */
function held(text: string, max: number, fallback: string): string {
  const tidied = text.replace(/\s+/g, ' ').trim();
  if (!tidied) return fallback;
  return tidied.length <= max ? tidied : tidied.slice(0, max).trimEnd();
}

/**
 * Writes a finished life's ending page, once. Called by `writeEnding` with
 * the attempt already claimed; a failure is its to log and count.
 *
 * The writer is shown the life; the server decides everything that is a fact
 * (why and when it ended, the final bars, who was closest). What comes back
 * is moderated like any life writing, by the age reached, and while the twist
 * never came out no word of it may say it: a writing that fails either is
 * written again, told why, `LIFE_WRITE_ATTEMPTS` in all.
 *
 * Both columns are written in one guarded statement: `ending` (the story
 * ending's shape, so status and the claim read it) and `life_ending`.
 */
export async function composeLifeEnding(
  userId: string,
  sessionId: string,
  deps: { generator: Generator; check?: LifeCheck }
): Promise<StoredEnding | null> {
  const [life, ended, labels] = await Promise.all([
    readLife(userId, sessionId),
    endedLifeOf(userId, sessionId),
    pickedLabels(sessionId),
  ]);
  if (!life || !ended) throw new NotFoundError('Life', sessionId);
  const { end, sheet } = ended;

  const beats = recapBeats(life.beats, labels);
  const candidates = endingCandidates(beats);
  const everyone = [...life.cast, ...life.dead];
  const closest = closestOf(
    everyone.map((member) => ({
      personId: member.personId,
      name: member.name,
      relationship: member.relationship,
      closeness: member.standing.closeness,
      died: member.diedAtAge !== null,
    }))
  );
  const lastBeat = life.beats.at(-1);
  const vars = {
    sheet,
    reason: end.reason,
    age: end.age,
    bars: end.bars as Bars,
    twistRevealed: ended.twistRevealed,
    summaries: Object.entries(life.summaries)
      .map(([stage, text]) => ({ stage: Number(stage), text }))
      .sort((a, b) => a.stage - b.stage),
    facts: life.facts,
    last: { headline: lastBeat?.headline ?? null, line: lastBeat?.outcome?.line ?? null },
    candidates: candidates.map(({ label, line, age }) => ({ label, line, age })),
    closest: closest
      ? { name: closest.name, relationship: closest.relationship, died: closest.died }
      : null,
    dead: life.dead.map((member) => ({
      name: member.name,
      relationship: member.relationship,
      diedAtAge: member.diedAtAge!,
    })),
  };

  const check = deps.check ?? getLifeCheck();
  const tells = twistPlayTells(sheet);
  let value: LifeEndingOutput | null = null;
  let refused: string | null = null;
  for (let attempt = 1; attempt <= LIFE_WRITE_ATTEMPTS && !value; attempt++) {
    const told: LifeEndingVars = refused ? { ...vars, refused } : vars;
    const written = await runOnceMore(() =>
      withDeadline(
        (signal) => deps.generator.run(lifeEndingPrompt, told, { signal }),
        LIFE_ENDING_DEADLINE_MS
      )
    );
    const said = written.value;
    const words = [said.title, said.summary, said.ambitionLine, said.cause, said.line];
    const rejected: string | null =
      (await rejectedByCheck(check, words, end.age)) ??
      (!ended.twistRevealed && leaksTwist(tells, words) ? 'twist' : null);
    if (rejected) {
      refused =
        rejected === 'twist'
          ? 'it stated or gave away the twist, which never came out in this life. Leave it unsaid in every field.'
          : 'it failed the content check. Write the same page within the rules above.';
      // A code and a count: never a word of what was written.
      console.warn(
        JSON.stringify({
          event: 'life_writing_rejected',
          sessionId,
          what: 'ending',
          reason: rejected,
          attempt,
        })
      );
      continue;
    }
    value = said;
  }
  if (!value) throw new GenerationUnusableError('A life ending could not be written');

  const { choices, fellBack } = endingChoices(value.keyChoices, candidates, beats);
  if (fellBack) {
    console.log(JSON.stringify({ event: 'life_ending_key_choices_fell_back', sessionId }));
  }
  const lifeEnding: LifeEnding = {
    title: held(value.title, ENDING_LIMITS.title, sheet.title).toLowerCase(),
    summary: held(value.summary, ENDING_LIMITS.summary, ''),
    ambition: {
      label: sheet.ambition.label,
      met: value.ambitionMet,
      line: held(value.ambitionLine, ENDING_LIMITS.line, '').toLowerCase(),
    },
    keyChoices: choices,
    closest: closest
      ? {
          personId: closest.personId,
          name: closest.name,
          relationship: closest.relationship,
          died: closest.died,
        }
      : null,
    cause: held(value.cause, ENDING_LIMITS.line, end.phrase).toLowerCase(),
    line: held(value.line, ENDING_LIMITS.line, '').toLowerCase(),
  };
  // The story ending's shape beside it: what the claim, the status and the
  // session's `ending` read.
  const ending: StoredEnding = {
    title: lifeEnding.title,
    summary: lifeEnding.summary,
    keyChoices: choices.map(({ turnId, label }) => ({ turnId, label })),
    storyNights: null,
    peopleMet: everyone.map((member) => member.name),
  };

  // Written once: a concurrent writer that got there first wins.
  const won = await db
    .update(storylineSessions)
    .set({ ending, lifeEnding })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        isNotNull(storylineSessions.endedAt),
        isNull(storylineSessions.ending)
      )
    )
    .returning({ id: storylineSessions.id });
  if (won.length > 0) {
    await track(userId, {
      name: 'life_ending_written',
      properties: {
        reason: end.reason,
        age: end.age,
        stage: end.stage,
        ambition_met: lifeEnding.ambition.met,
      },
    });
  }
  const [stored] = await db
    .select({ ending: storylineSessions.ending })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return stored?.ending ?? ending;
}

/** The bars of an ended life with nothing missing, for a view. */
export function endBars(end: LifeEnd): Bars {
  return Object.fromEntries(BARS.map((bar) => [bar, end.bars[bar]])) as Bars;
}

/** Whether these sessions are lives: by id, for a caller holding several. */
export async function lifeSessionIds(sessionIds: readonly string[]): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db
    .select({ id: storylineSessions.id })
    .from(storylineSessions)
    .where(and(inArray(storylineSessions.id, [...sessionIds]), isNotNull(storylineSessions.stage)));
  return new Set(rows.map((row) => row.id));
}
