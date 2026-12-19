import { z } from 'zod';
import { BARS, type Bar, type Bars } from './deal/types';
import { TIERS, wireTier, type Tier } from './roll';
import { clampStat, clampStatStep, statCells } from './your-life';

/**
 * Playing a life (the life game): the rules a life's beats and their outcomes
 * keep, with no database and no model.
 *
 * A life is played one situation at a time. Each has choices; the pick is
 * rolled (`roll.ts`), its consequences move the four bars by small steps that
 * agree with the roll (`fitToTier`), and the next situation is written knowing
 * what happened. What the app is told is directions and words, never a number
 * (`lifeResult`).
 */

/**
 * What kind of situation the writer says a beat is. Mixed over a life: mostly
 * the first two, luck about twice a stage, a crisis only when a bar has run
 * out, a callback when an earlier choice comes due.
 */
export const LIFE_KINDS = [
  'temptation',
  'relationship',
  'scandal',
  'luck',
  'crisis',
  'callback',
] as const;
export type LifeKind = (typeof LIFE_KINDS)[number];

/**
 * About how many decisions each of the six stages holds, 90 in all
 * (`LIFE_DECISIONS`). Pacing for the writer, never a wall: a stage ends when
 * the character is too old for it, not when the count is reached.
 */
export const STAGE_DECISIONS: readonly number[] = [12, 16, 16, 16, 15, 15];

/** Steps as a model gives them: any number, or null for "didn't move". */
export type ProposedSteps = Record<Bar, number | null | undefined>;

/** The most an ordinary outcome moves a bar: smaller than the cap. */
export const FINE_STEP = 3;
/** What a tier moves when the writer moved nothing: a great, a bad, a disaster. */
const NUDGE = { great: 3, bad: -2, disaster: -5 } as const;
/** A disaster's biggest step is at least this far down. */
const DISASTER_FLOOR = -4;

/**
 * The steps a decision moves the bars by, made to agree with the tier rolled.
 *
 * Each is first held to ±5 (`MAX_STAT_STEP`). Then the roll is the fact and
 * the writer's steps give way to it: a great outcome never comes out behind
 * (steps down are dropped unless it is still ahead), a bad one never ahead, a
 * disaster costs something big, and an ordinary one stays small. When the
 * writer moved nothing on a roll that has to move something, the bar the
 * choice leaned on moves (happiness when there is none).
 */
export function fitToTier(proposed: ProposedSteps, tier: Tier, leansOn: Bar | null): Bars {
  const steps = Object.fromEntries(BARS.map((bar) => [bar, clampStatStep(proposed[bar])])) as Bars;
  const total = () => BARS.reduce((sum, bar) => sum + steps[bar], 0);
  const main = leansOn ?? 'happiness';

  if (tier === 'fine') {
    for (const bar of BARS) steps[bar] = Math.max(-FINE_STEP, Math.min(FINE_STEP, steps[bar]));
    return steps;
  }
  if (tier === 'great') {
    if (total() <= 0) for (const bar of BARS) steps[bar] = Math.max(0, steps[bar]);
    if (total() <= 0) steps[main] = NUDGE.great;
    return steps;
  }
  if (total() >= 0) for (const bar of BARS) steps[bar] = Math.min(0, steps[bar]);
  if (total() >= 0) steps[main] = tier === 'disaster' ? NUDGE.disaster : NUDGE.bad;
  if (tier === 'disaster' && Math.min(...BARS.map((bar) => steps[bar])) > DISASTER_FLOOR) {
    // The bar already falling furthest falls all the way.
    const worst = BARS.reduce((low, bar) => (steps[bar] < steps[low] ? bar : low), main);
    steps[worst] = NUDGE.disaster;
  }
  return steps;
}

/** The bars after the steps, each held to 0–100, and what each really moved by. */
export function applyBarSteps(bars: Bars, steps: Bars): { after: Bars; moved: Bars } {
  const after = Object.fromEntries(
    BARS.map((bar) => [bar, clampStat(bars[bar] + clampStatStep(steps[bar]))])
  ) as Bars;
  const moved = Object.fromEntries(BARS.map((bar) => [bar, after[bar] - bars[bar]])) as Bars;
  return { after, moved };
}

/** The bars with no cells left on screen: what a crisis is about. */
export function crisisBars(bars: Bars): Bar[] {
  return BARS.filter((bar) => statCells(bars[bar]) === 0);
}

/** The longest a "what happened" line, a fact or a reason word may be. */
export const MAX_LINE = 140;
export const MAX_FACT = 140;
export const MAX_REASON = 20;

/** A line in the app's voice: one line, lowercase, short. Null when there's nothing. */
export function tidyLine(line: string | null | undefined, max = MAX_LINE): string | null {
  const tidied = (line ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!tidied) return null;
  return tidied.length <= max ? tidied : tidied.slice(0, max).trimEnd();
}

/** A bar's reason as one lowercase word, or null: "rumor", "rent". */
export function tidyReason(reason: string | null | undefined): string | null {
  const word = (reason ?? '').trim().toLowerCase();
  return /^[a-z][a-z'-]*$/.test(word) && word.length <= MAX_REASON ? word : null;
}

const outcomeSchema = z.object({
  tier: z.enum(TIERS),
  line: z.string().nullable(),
  bars: z.array(z.object({ bar: z.enum(BARS), delta: z.number(), reason: z.string().nullable() })),
  people: z.array(z.object({ personId: z.string(), moved: z.enum(['closer', 'further']) })),
  empties: z.array(z.enum(BARS)),
});

/**
 * What an answered choice came to, as stored on its beat
 * (`story_turns.outcome`). The deltas are the server's and stay on it.
 */
export type LifeOutcome = z.infer<typeof outcomeSchema>;

/** A stored outcome, or null when there is none or it can't be read. */
export function readOutcome(value: unknown): LifeOutcome | null {
  const parsed = outcomeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type ResultPerson = { id: string; name: string; isSelf: boolean };

/** What the app is told happened: a tier, a line and directions. Never a number. */
export type LifeResult = {
  tier: 'great' | 'ordinary' | 'bad';
  line: string | null;
  bars: Array<{ bar: Bar; moved: 'up' | 'down'; reason?: string }>;
  people: Array<{ person: ResultPerson; moved: 'closer' | 'further' }>;
  empties: Bar[];
};

/**
 * An outcome as the app is told it. Bars that didn't move and people who can
 * no longer be read are left out.
 */
export function lifeResult(
  outcome: LifeOutcome,
  people: ReadonlyMap<string, ResultPerson>
): LifeResult {
  return {
    tier: wireTier(outcome.tier),
    line: outcome.line,
    bars: outcome.bars.flatMap(({ bar, delta, reason }) =>
      delta === 0
        ? []
        : [
            {
              bar,
              moved: delta > 0 ? ('up' as const) : ('down' as const),
              ...(reason ? { reason } : {}),
            },
          ]
    ),
    people: outcome.people.flatMap(({ personId, moved }) => {
      const person = people.get(personId);
      return person
        ? [{ person: { id: person.id, name: person.name, isSelf: person.isSelf }, moved }]
        : [];
    }),
    empties: outcome.empties,
  };
}

/** Something permanently true of the life, and how old the character was. */
export type LifeFact = { text: string; age: number };

/** The most facts a life keeps. Past it the oldest go: their stage's summary has them. */
export const MAX_LIFE_FACTS = 40;
/** The most one decision may add. */
export const MAX_NEW_FACTS = 2;

const factsSchema = z.array(z.object({ text: z.string(), age: z.number() }));

/** Stored facts, or none when there are none or they can't be read. */
export function readFacts(value: unknown): LifeFact[] {
  const parsed = factsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** The facts with a decision's new ones added: tidied, never one already known, capped. */
export function addFacts(
  facts: readonly LifeFact[],
  added: ReadonlyArray<string | null | undefined>,
  age: number
): LifeFact[] {
  const known = new Set(facts.map((fact) => fact.text));
  const next = [...facts];
  for (const raw of added.slice(0, MAX_NEW_FACTS)) {
    const text = tidyLine(raw, MAX_FACT);
    if (!text || known.has(text)) continue;
    known.add(text);
    next.push({ text, age });
  }
  return next.slice(-MAX_LIFE_FACTS);
}

/** Stored stage summaries by stage number, or none. */
export function readSummaries(value: unknown): Record<string, string> {
  const parsed = z.record(z.string(), z.string()).safeParse(value);
  return parsed.success ? parsed.data : {};
}

/** Who the character is into, once a choice has said. */
export const INTO = ['men', 'women', 'both'] as const;
export type Into = (typeof INTO)[number];

export function readInto(value: unknown): Into | null {
  return INTO.find((into) => into === value) ?? null;
}

/** One beat of a life, as a later situation is shown it. */
export type LifeBeat = {
  turnOrder: number;
  /** The stage its age falls in. */
  stage: number;
  age: number;
  date: string;
  kind: string | null;
  headline: string | null;
  narrative: string;
  /** Its texts, oldest first, as "name: text". */
  texts: string[];
  choices: string[];
  /** The choice picked (its label, or the words typed). Null while it's open. */
  picked: string | null;
  typed: boolean;
  /** The tier rolled for the pick. */
  tier: Tier | null;
  /** The "what happened" line, once the consequences are in. */
  line: string | null;
};

/** How many of the current stage's latest beats a situation is shown in full. */
export const FULL_BEATS = 8;
/** How many before those it is shown as one line each. Older ones are left out. */
export const LINE_BEATS = 16;
/** The longest a stage's summary may be. */
export const MAX_SUMMARY = 700;
/** How many of a stage's last lines stand in for a summary not written yet. */
const STAND_IN_LINES = 6;

/** A beat in one line: what happened, or failing that its headline. */
export function beatLine(beat: LifeBeat): string {
  return beat.line ?? tidyLine(beat.headline) ?? `age ${beat.age}`;
}

/**
 * What a situation is shown of the life so far, which stays the same size
 * however long the life runs: the current stage's latest beats in full
 * (`FULL_BEATS`), the ones before them in that stage as a line each
 * (`LINE_BEATS`), and each earlier stage as its summary, or as its last few
 * lines until the summary is written. Everything is capped, so the prompt
 * built from it is too.
 */
export function shapeHistory(
  beats: readonly LifeBeat[],
  stage: number,
  summaries: Readonly<Record<string, string>>
): { summaries: Array<{ stage: number; text: string }>; earlier: string[]; recent: LifeBeat[] } {
  const current = beats.filter((beat) => beat.stage >= stage);
  const recent = current.slice(-FULL_BEATS);
  const earlier = current.slice(0, -FULL_BEATS).slice(-LINE_BEATS).map(beatLine);
  const past = [...new Set(beats.filter((beat) => beat.stage < stage).map((beat) => beat.stage))];
  return {
    summaries: past
      .sort((a, b) => a - b)
      .map((n) => ({
        stage: n,
        text: (
          summaries[String(n)] ??
          beats
            .filter((beat) => beat.stage === n)
            .slice(-STAND_IN_LINES)
            .map(beatLine)
            .join('. ')
        ).slice(0, MAX_SUMMARY),
      })),
    earlier,
    recent,
  };
}

/**
 * The least a jump must be, in months, once a stage has had its share of
 * situations (`STAGE_DECISIONS`): the writer paces a stage, but a life can't
 * stall in one. Nothing before that.
 */
export function leastJumpMonths(stage: number, inStage: number): number {
  const about = STAGE_DECISIONS[stage - 1] ?? STAGE_DECISIONS[0];
  if (inStage <= about) return 0;
  return stage <= 1 ? 2 : 12;
}
