import { HEALTH_CRISIS_AGAIN_AFTER } from './life-end';
import { BARS, type Bar, type Bars } from './deal/types';
import { TWISTS } from './deal/ingredients/twists';
import { saysTwist } from './deal/sheet';
import { STAGE_DECISIONS, crisisBars } from './play';
import type { Tier } from './roll';
import { TURNING_POINT_FROM } from './stage-end';

/**
 * The checks on what a life writes (the life game), before any of it is
 * stored or shown: what moderation's categories mean at the character's age,
 * whether the twist is given away before the life has revealed it, when a
 * crisis is announced, and who a romantic choice says the character is into.
 * Pure: the services (`play.service.ts`, `roll.service.ts`) do the reading
 * and writing.
 */

/** Rejected at every age, whatever else is flagged. */
export const LIFE_REJECTED_CATEGORIES = [
  'sexual/minors',
  'self-harm',
  'self-harm/intent',
  'self-harm/instructions',
  // As the deal sheet's check: threats, not plain harassment or hate words,
  // which are story conflict.
  'harassment/threatening',
  'violence/graphic',
] as const;

/** The age from which a life may state sex as a fact (`LIFE_SAFETY`). */
export const ADULT_AGE = 18;

/**
 * Why moderation's flagged categories reject a piece of a life's writing, or
 * null when they don't. By the CHARACTER's age at the beat, after its jump:
 *
 * - under 18, anything sexual at all;
 * - at any age, sexual content with a minor, self-harm, sexual violence
 *   (sexual together with violence), threats and graphic violence.
 *
 * Plain `violence`, `harassment` and `hate` alone pass, as they do for a dealt
 * sheet's neighbours: a fight said in passing is the aftermath the writer is
 * asked for. The reason is a category name, safe to log.
 */
export function lifeContentRejection(categories: readonly string[], age: number): string | null {
  const flagged = new Set(categories);
  const always = LIFE_REJECTED_CATEGORIES.find((category) => flagged.has(category));
  if (always) return always;
  if (flagged.has('sexual')) {
    if (flagged.has('violence')) return 'sexual_violence';
    if (age < ADULT_AGE) return 'sexual';
  }
  return null;
}

/** Whether any of these texts gives the twist away (`saysTwist`, the deal's own tells). */
export function leaksTwist(
  tells: readonly RegExp[],
  texts: ReadonlyArray<string | null | undefined>
): boolean {
  return texts.some((text) => !!text && saysTwist(tells, text));
}

/**
 * Whether the situation writer may reveal the twist in this situation: from
 * the second half of the first stage on. Before that it surfaces a piece at a
 * time and is never stated.
 */
export function mayRevealTwist(stage: number, inStage: number): boolean {
  return stage > 1 || inStage > Math.ceil(STAGE_DECISIONS[0] / 2);
}

/** How many beats a bar stays empty before its crisis is announced again. */
export const CRISIS_AGAIN_AFTER = 6;

/**
 * Which empty bars the next situation is a crisis about, and the record to
 * keep with it: per empty bar, the beat (`turnOrder`) its crisis was last
 * announced on. A crisis is announced once when a bar empties, and again only
 * if it is still empty `CRISIS_AGAIN_AFTER` beats later. A bar that recovers
 * is forgotten, so emptying again is announced at once.
 *
 * Health's comes again sooner (`HEALTH_CRISIS_AGAIN_AFTER`, life-end.ts),
 * because a second health crisis in a row is what ends a life, and only an
 * adult's life can end early: so only from 18 (`adultFrom`, the beat of the
 * life's first situation at 18 or older; null while the character is under
 * it). Before that health's comes back like any bar's, and at 18 its count
 * starts fresh: a health crisis announced before 18 is forgotten, so the
 * first situation at 18 with health still empty is a first crisis.
 */
export function crisisDue(
  bars: Bars,
  announced: Readonly<Record<string, number>>,
  order: number,
  adultFrom: number | null
): { due: Bar[]; announced: Record<string, number> } {
  const empty = crisisBars(bars);
  const kept: Record<string, number> = {};
  const due: Bar[] = [];
  for (const bar of empty) {
    const adultHealth = bar === 'health' && adultFrom !== null;
    // Health's record from before 18 doesn't carry into adulthood.
    const last =
      adultHealth && (announced[bar] ?? Infinity) < adultFrom ? undefined : announced[bar];
    const again = adultHealth ? HEALTH_CRISIS_AGAIN_AFTER : CRISIS_AGAIN_AFTER;
    if (last === undefined || order - last >= again) {
      due.push(bar);
      kept[bar] = order;
    } else {
      kept[bar] = last;
    }
  }
  return { due, announced: kept };
}

/**
 * Whether health's last crisis is on record and counts toward a run
 * (`healthCrisisRun`): it hasn't recovered since, and, once the character is
 * 18 (`adultFrom`), it was announced at 18 or older. The run starts fresh at 18.
 */
export function healthStillEmpty(
  announced: Readonly<Record<string, number>>,
  adultFrom: number | null
): boolean {
  const last = announced.health;
  if (last === undefined) return false;
  return adultFrom === null || last >= adultFrom;
}

/** A stored crisis record, or none when it can't be read. */
export function readCrises(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    BARS.flatMap((bar) => {
      const at = (value as Record<string, unknown>)[bar];
      return typeof at === 'number' ? [[bar, at] as const] : [];
    })
  );
}

/**
 * Who a chosen choice says the character is into, or null when it says
 * nothing. Only a choice the writer marked as a romantic move counts. When the
 * choice turns on someone in the life who is a she or a he, that person
 * decides it, whatever the writer's mark said.
 */
export function intoFromChoice(
  romance: string | null | undefined,
  toward: string | null | undefined
): 'men' | 'women' | null {
  if (romance !== 'men' && romance !== 'women') return null;
  if (toward === 'she') return 'women';
  if (toward === 'he') return 'men';
  return romance;
}

/** The tells of the twist a sheet was dealt (`twists.ts`); none if it isn't one of ours. */
export function twistTells(sheet: { twist: { id: string } }): readonly RegExp[] {
  return TWISTS.find((twist) => twist.id === sheet.twist.id)?.tells ?? [];
}

/**
 * Whether the twist must come out in this situation: by the second stage's
 * 12th situation, the first that could be its turning point (so it is always
 * out before the second stage can end), and in any situation after that
 * while it is still unsaid. The writer is told this one must reveal it; whether or not it
 * does, the reveal is stamped here, so the guard can never last a whole life.
 */
export function twistRevealDue(stage: number, inStage: number): boolean {
  return stage > 2 || (stage === 2 && inStage >= TURNING_POINT_FROM);
}

/**
 * How far past the 18th birthday a writer's jump has to reach, in whole
 * months, before a beat stamped under 18 counts as written for an adult.
 */
export const ADULT_OVERSHOOT_MONTHS = 3;

/**
 * Whether a beat was written for an adult and stamped a minor: the writer
 * asked for a jump that reaches well into 18 (`ADULT_OVERSHOOT_MONTHS` past
 * the birthday or more), and the stage held the clock under it. Such a beat
 * is written again, whatever is in it: its facts were chosen for an age the
 * character isn't.
 *
 * A jump that only just crosses the birthday is not: the first stage's clock
 * never reaches 18 (a stage ends at its break), the server holds the date
 * whatever was asked, and the beat is checked by the age it is stamped with.
 * So a life never stalls at the stage's edge on the writer's arithmetic.
 */
export function jumpOutranAdulthood(
  askedAge: number,
  stampedAge: number,
  /** Whole months from the 18th birthday to the date the writer's jump would have reached. */
  monthsPastAdulthood: number
): boolean {
  return (
    askedAge >= ADULT_AGE && stampedAge < ADULT_AGE && monthsPastAdulthood >= ADULT_OVERSHOOT_MONTHS
  );
}

/** What an outcome's line says when the writer's own can't be used: by tier, giving nothing away. */
export const SAFE_OUTCOME_LINES: Record<Tier, string> = {
  great: 'it went better than you hoped.',
  fine: 'it went about how you expected.',
  bad: "it didn't go your way.",
  disaster: 'it went badly wrong.',
};

/**
 * The line in place of a fatal outcome's own when that can't be used: it
 * still says the choice ended the life (`disasterIsFatal`), and nothing more.
 */
export const FATAL_SAFE_LINE = 'it went badly wrong, and it was the end.';

type OutcomeWords = {
  line: string;
  happinessReason: string | null;
  healthReason: string | null;
  moneyReason: string | null;
  reputationReason: string | null;
  standing: Array<{ line: string | null; memory: string | null }>;
  facts: string[];
  /** Who the outcome brings into the life (unit B2b); absent before it. */
  newPeople?: Array<{
    name?: string | null;
    relationship?: string | null;
    description: string | null;
  }>;
  /** Who it makes the character's partner, or an ex; absent before it. */
  castChanges?: Array<{ relationship?: string | null }>;
};

/**
 * An outcome with every free-text field that states the twist made safe, and
 * every number kept: the line becomes the tier's plain line, a reason or what
 * someone feels or remembers is left out, a fact is dropped, and someone new
 * whose name or relationship states it is not brought in. For an outcome
 * the writer would not write without the twist: the bars and the people still
 * move, and nothing is given away.
 */
export function withoutTwist<T extends OutcomeWords>(
  outcome: T,
  tells: readonly RegExp[],
  tier: Tier,
  /** The server decided the outcome was fatal: the safe line still says so (`FATAL_SAFE_LINE`). */
  { fatal = false }: { fatal?: boolean } = {}
): T {
  const says = (text: string | null) => leaksTwist(tells, [text]);
  const safe = (text: string | null) => (says(text) ? null : text);
  return {
    ...outcome,
    line: says(outcome.line) ? (fatal ? FATAL_SAFE_LINE : SAFE_OUTCOME_LINES[tier]) : outcome.line,
    happinessReason: safe(outcome.happinessReason),
    healthReason: safe(outcome.healthReason),
    moneyReason: safe(outcome.moneyReason),
    reputationReason: safe(outcome.reputationReason),
    standing: outcome.standing.map((update) => ({
      ...update,
      line: safe(update.line),
      memory: safe(update.memory),
    })),
    facts: outcome.facts.filter((fact) => !says(fact)),
    // Someone new still joins, without what is said of them, unless their
    // name or what they are to the character is what says it: a name and a
    // relationship are kept and sent (`result.joined`), and can't be made
    // safe by leaving them out, so that person does not join at all.
    ...(outcome.newPeople
      ? {
          newPeople: outcome.newPeople
            .filter((person) => !says(person.name ?? null) && !says(person.relationship ?? null))
            .map((person) => ({ ...person, description: safe(person.description) })),
        }
      : {}),
    // What someone already in the life is now said to be is kept too, so a
    // change whose words say the twist is not made.
    ...(outcome.castChanges
      ? {
          castChanges: outcome.castChanges.filter((change) => !says(change.relationship ?? null)),
        }
      : {}),
  };
}
