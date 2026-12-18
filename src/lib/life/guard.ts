import { BARS, type Bar, type Bars } from './deal/types';
import { TWISTS } from './deal/ingredients/twists';
import { saysTwist } from './deal/sheet';
import { STAGE_DECISIONS, crisisBars } from './play';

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
 */
export function crisisDue(
  bars: Bars,
  announced: Readonly<Record<string, number>>,
  order: number
): { due: Bar[]; announced: Record<string, number> } {
  const empty = crisisBars(bars);
  const kept: Record<string, number> = {};
  const due: Bar[] = [];
  for (const bar of empty) {
    const last = announced[bar];
    if (last === undefined || order - last >= CRISIS_AGAIN_AFTER) {
      due.push(bar);
      kept[bar] = order;
    } else {
      kept[bar] = last;
    }
  }
  return { due, announced: kept };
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
