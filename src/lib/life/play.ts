import { z } from 'zod';
import { BARS, type Bar, type Bars } from './deal/types';
import { LIFE_END_REASONS, type LifeEndReason } from './life-end';
import { TIERS, wireTier, type Tier } from './roll';
import { MAX_STAT_STEP, clampStat, clampStatStep, statCells } from './your-life';
import { TAB_CATEGORIES } from '@/lib/phone/tab/category';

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
 * out, a callback when an earlier choice comes due, and a fork (concrete
 * named options, each with a hint) two or three times a stage, when the
 * server says one is due.
 */
export const LIFE_KINDS = [
  'temptation',
  'relationship',
  'scandal',
  'luck',
  'crisis',
  'callback',
  // Only where the server said one is due (`forkDue`, forks.ts): a beat the
  // writer calls a fork on its own is kept as a temptation.
  'fork',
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

/**
 * The steps with a bank beat's money in place of the outcome's own money
 * step (`moneyMove`, money.ts): the bank already moved, so the bar goes the
 * way the money did. Then every rule of the roll's tier still holds, made to
 * on the other three bars (the one the choice leaned on first; never money,
 * which is the bank's):
 *
 * - an ordinary outcome stays small: every bar within ±3, money included;
 * - a great one never comes out behind;
 * - a bad one or a disaster never comes out ahead or level;
 * - a disaster costs something big (a bar down four or more), whatever the
 *   bank brought in.
 */
export function withBankStep(steps: Bars, tier: Tier, leansOn: Bar | null, bankStep: number): Bars {
  const most = tier === 'fine' ? FINE_STEP : MAX_STAT_STEP;
  const held = (step: number) => Math.max(-most, Math.min(most, clampStatStep(step)));
  const next = Object.fromEntries(BARS.map((bar) => [bar, held(steps[bar])])) as Bars;
  next.money = held(bankStep);
  const total = () => BARS.reduce((sum, bar) => sum + next[bar], 0);
  const first: Bar = leansOn && leansOn !== 'money' ? leansOn : 'happiness';
  // The other three bars, the one the choice leaned on first.
  const others = [first, ...BARS.filter((bar) => bar !== 'money' && bar !== first)];
  if (tier === 'great' && total() <= 0) {
    // As `fitToTier`: steps down give way, then as much is added as it takes.
    for (const bar of others) next[bar] = Math.max(0, next[bar]);
    for (const bar of others) {
      if (total() > 0) break;
      const want = bar === first ? Math.max(NUDGE.great, 1 - total()) : 1 - total();
      next[bar] = Math.min(MAX_STAT_STEP, next[bar] + want);
    }
  }
  if ((tier === 'bad' || tier === 'disaster') && total() >= 0) {
    const nudge = tier === 'disaster' ? -NUDGE.disaster : -NUDGE.bad;
    for (const bar of others) next[bar] = Math.min(0, next[bar]);
    for (const bar of others) {
      if (total() < 0) break;
      const want = bar === first ? Math.max(nudge, 1 + total()) : 1 + total();
      next[bar] = Math.max(-MAX_STAT_STEP, next[bar] - want);
    }
  }
  if (tier === 'disaster' && Math.min(...BARS.map((bar) => next[bar])) > DISASTER_FLOOR) {
    // The bar already falling furthest (never money) falls all the way.
    const worst = others.reduce((low, bar) => (next[bar] < next[low] ? bar : low), first);
    next[worst] = NUDGE.disaster;
  }
  return next;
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
  /**
   * Who time lowered on the jump into the situation this answers, said once
   * (`driftSaid`, drift-said.ts): person ids. Never someone the outcome
   * itself moved, or who was on the beat. Absent on an older outcome: none.
   */
  drifted: z.array(z.string()).default([]),
  /**
   * Who was in the situation this answers: on what it arrived on, who the
   * choice turned on, and who the outcome was about (person ids). The record
   * of who the player has ever met on screen (`metInLife`): someone never in
   * one is never said to have drifted or gone quiet. Absent on an older
   * outcome: none.
   */
  seen: z.array(z.string()).default([]),
  /**
   * Who this outcome made the character's partner, or an ex (`kindChange`,
   * cast-kind.ts), and what each is to them now. Absent on an older outcome.
   */
  changed: z
    .array(
      z.object({
        personId: z.string(),
        kind: z.enum(['partner', 'ex']),
        relationship: z.string(),
      })
    )
    .default([]),
  /**
   * What kind of money the entry in `moneyCents` was (`TAB_CATEGORIES`,
   * tab/category.ts): the outcome writer's pick. Null when it gave none, or
   * on an older outcome: the ledger reads that as `other`.
   */
  moneyCategory: z.enum(TAB_CATEGORIES).nullable().default(null),
  /**
   * Who this outcome brought into the life (`admitJoiners`, joiners.ts), and
   * what each is to the character. Absent on an outcome stored before anyone
   * could join: none.
   */
  joined: z.array(z.object({ personId: z.string(), relationship: z.string() })).default([]),
  /**
   * The entry this outcome wrote in the life's bank account, signed, in
   * cents (`moneyMove`, money.ts): the money bar's step in dollars. Null when
   * it wrote none (the bar didn't move, or a bank surface on the beat is the
   * entry). The ledger reads it (`tab/ledger.ts`); never sent to the app here.
   */
  moneyCents: z.number().int().nullable().default(null),
  /**
   * `moneyCents` only clears a debt: a bank surface on the beat brought money
   * in, the bar came off zero, and the account was still under zero.
   */
  debtCleared: z.boolean().default(false),
  /**
   * Who in the cast died in the situation this answers (`deathDue`,
   * deaths.ts), with the years the app shows. Absent on an outcome stored
   * before anyone could die: none.
   */
  died: z
    .array(
      z.object({
        personId: z.string(),
        relationship: z.string().nullable(),
        bornYear: z.number().int().nullable(),
        diedYear: z.number().int(),
      })
    )
    .default([]),
  /** The life ended with this outcome, and why (`earlyEnd`, or old age). Null otherwise. */
  ended: z.enum(LIFE_END_REASONS).nullable().default(null),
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
  /**
   * Who this outcome made the character's partner, or an ex, and what each
   * is to them now. Said once, on this result. Absent when nobody did.
   */
  changed?: Array<{ person: ResultPerson; kind: 'partner' | 'ex'; relationship: string }>;
  tier: 'great' | 'ordinary' | 'bad';
  line: string | null;
  bars: Array<{ bar: Bar; moved: 'up' | 'down'; reason?: string }>;
  /**
   * Who moved closer or further. `drifted`: time did it, not this choice
   * (they faded on the jump into the situation), said on this result only.
   */
  people: Array<{ person: ResultPerson; moved: 'closer' | 'further'; drifted?: true }>;
  empties: Bar[];
  /** Who joined the life with this outcome. Absent when nobody did. */
  joined?: Array<{ person: ResultPerson; relationship: string }>;
  /** Who died in the situation this answers. Absent when nobody did. */
  died?: Array<{
    person: ResultPerson;
    relationship: string | null;
    bornYear: number | null;
    diedYear: number;
  }>;
  /** The situation was a death in the cast: shown as a loss, never as a bad outcome. Absent otherwise. */
  loss?: true;
  /** The life ended with this outcome, and why. Absent otherwise. */
  ended?: { reason: LifeEndReason };
};

/**
 * An outcome as the app is told it. Bars that didn't move and people who can
 * no longer be read are left out.
 */
export function lifeResult(
  outcome: LifeOutcome,
  people: ReadonlyMap<string, ResultPerson>
): LifeResult {
  const joined = outcome.joined.flatMap(({ personId, relationship }) => {
    const person = people.get(personId);
    return person
      ? [{ person: { id: person.id, name: person.name, isSelf: person.isSelf }, relationship }]
      : [];
  });
  const changed = outcome.changed.flatMap(({ personId, kind, relationship }) => {
    const person = people.get(personId);
    return person
      ? [
          {
            person: { id: person.id, name: person.name, isSelf: person.isSelf },
            kind,
            relationship,
          },
        ]
      : [];
  });
  /** The outcome wrote a debit of its own (never the entry that clears a debt). */
  const owed = (outcome.moneyCents ?? 0) < 0;
  const died = outcome.died.flatMap(({ personId, ...years }) => {
    const person = people.get(personId);
    return person
      ? [{ person: { id: person.id, name: person.name, isSelf: person.isSelf }, ...years }]
      : [];
  });
  return {
    ...(joined.length ? { joined } : {}),
    ...(died.length ? { died } : {}),
    // A death in the cast is a loss whatever was rolled, even if the person
    // can no longer be read.
    ...(outcome.died.length ? { loss: true as const } : {}),
    ...(outcome.ended ? { ended: { reason: outcome.ended } } : {}),
    tier: wireTier(outcome.tier),
    line: outcome.line,
    bars: outcome.bars
      .flatMap(({ bar, delta, reason }) => {
        // A debit written with the money bar already empty moved no bar, and
        // is still money gone: the result says so, so it agrees with the bank.
        const debited = bar === 'money' && delta === 0 && owed;
        return delta === 0 && !debited
          ? []
          : [
              {
                bar,
                moved: delta > 0 ? ('up' as const) : ('down' as const),
                ...(reason ? { reason } : {}),
              },
            ];
      })
      .concat(
        owed && !outcome.bars.some(({ bar }) => bar === 'money')
          ? [{ bar: 'money' as const, moved: 'down' as const }]
          : []
      ),
    people: [
      ...outcome.people.map((moved) => ({ ...moved, drifted: false })),
      // Time's doing, never beside a move the choice itself made.
      ...outcome.drifted
        .filter((personId) => !outcome.people.some((moved) => moved.personId === personId))
        .map((personId) => ({ personId, moved: 'further' as const, drifted: true })),
    ].flatMap(({ personId, moved, drifted }) => {
      const person = people.get(personId);
      return person
        ? [
            {
              person: { id: person.id, name: person.name, isSelf: person.isSelf },
              moved,
              ...(drifted ? { drifted: true as const } : {}),
            },
          ]
        : [];
    }),
    empties: outcome.empties,
    ...(changed.length ? { changed } : {}),
  };
}

/** Every person an outcome names, for whoever looks them up before `lifeResult`. */
export function outcomePersonIds(outcome: LifeOutcome): string[] {
  return [
    ...new Set([
      ...outcome.people.map((p) => p.personId),
      ...outcome.joined.map((p) => p.personId),
      ...outcome.drifted,
      ...outcome.changed.map((p) => p.personId),
      ...outcome.died.map((p) => p.personId),
    ]),
  ];
}

/** Something permanently true of the life, and how old the character was. */
export type LifeFact = {
  text: string;
  age: number;
  /** The pick of a big fork (forks.ts): never dropped, however many facts follow. */
  fork?: boolean;
};

/**
 * The most facts a life keeps, a fork's picks aside (those are always kept:
 * at most fifteen in a life). Past it the oldest go: their stage's summary
 * has them.
 */
export const MAX_LIFE_FACTS = 40;
/** The most one decision may add. */
export const MAX_NEW_FACTS = 2;

const factsSchema = z.array(
  z.object({ text: z.string(), age: z.number(), fork: z.literal(true).optional() })
);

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
  return capFacts(next);
}

/** The newest `MAX_LIFE_FACTS` ordinary facts and every fork's pick, in the order they were added. */
function capFacts(facts: readonly LifeFact[]): LifeFact[] {
  const over = facts.filter((fact) => !fact.fork).length - MAX_LIFE_FACTS;
  if (over <= 0) return [...facts];
  let dropped = 0;
  return facts.filter((fact) => fact.fork || ++dropped > over);
}

/**
 * The facts with a fork's pick added: what the option picked makes
 * permanently true (written with the option, `ForkOption.fact`). Marked, so
 * it is never dropped; the same pick recorded twice is one fact.
 */
export function addForkFact(
  facts: readonly LifeFact[],
  fact: string | null | undefined,
  age: number
): LifeFact[] {
  const text = tidyLine(fact, MAX_FACT);
  if (!text) return [...facts];
  if (facts.some((known) => known.text === text)) {
    return facts.map((known) => (known.text === text ? { ...known, fork: true as const } : known));
  }
  return capFacts([...facts, { text, age, fork: true }]);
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
  /** What it arrived on, oldest first: texts as "name: text", anything else as one line. */
  texts: string[];
  /** The choices offered; a fork's with their hint, "label (hint)". */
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
