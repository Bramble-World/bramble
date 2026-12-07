import {
  CONTEXT_ABOUT_MAX_CHARS,
  CONTEXT_DETAIL_MAX_CHARS,
  CONTEXT_MAX_PEOPLE,
  chatgptContextSchema,
  isUnnamed,
  type ChatGPTContext,
} from './context';
import { roleName } from '@/lib/people/role-name';

/** The longest a person's name or relationship may be (`contextPersonSchema`). */
const SHORT_MAX_CHARS = 40;

/** What `fitSituation` had to do, by field: counts only, for the log. */
export type FitNote =
  | 'about'
  | 'people'
  | 'name'
  | 'relationship'
  | 'details'
  | 'you'
  | 'no_text'
  | 'no_people'
  | 'unnamed';

type RawPerson = { name?: string | null; relationship?: string | null; details?: string | null };
type RawSituation = {
  about?: string | null;
  people?: readonly (RawPerson | null | undefined)[] | null;
  you?: string | null;
};

/**
 * One situation from `chatgpt.situations`, made to fit what a story takes
 * (`chatgptContextSchema`), or null when there is nothing to write from.
 *
 * Trimmed, not dropped: a situation with a fourth person or a long sentence
 * about someone used to be thrown away whole, so a link full of real
 * situations answered "chatgpt didn't find a story there". Now it keeps the
 * first three people and shortens what's long at a sentence or word, and only
 * a situation with no text or no named person is dropped.
 *
 * With `unnamed` (only the link's fallback, chatgpt.service.ts), a person with
 * no name but a relationship is kept by their role (`roleName`: "your ex"),
 * never with a name made up for them, and noted as `unnamed`.
 */
export function fitSituation(
  raw: RawSituation,
  { unnamed = false }: { unnamed?: boolean } = {}
): {
  context: ChatGPTContext | null;
  notes: FitNote[];
} {
  const notes: FitNote[] = [];
  const about = shorten(raw.about, CONTEXT_ABOUT_MAX_CHARS, () => notes.push('about'));
  if (!about) return { context: null, notes: [...notes, 'no_text'] };

  const named = (raw.people ?? []).flatMap((person) => {
    const name = shorten(person?.name, SHORT_MAX_CHARS, () => notes.push('name'));
    const role = !name && unnamed ? roleName(person?.relationship) : '';
    if (!name && !role) return [];
    const details = shorten(person?.details, CONTEXT_DETAIL_MAX_CHARS, () => notes.push('details'));
    if (role) {
      notes.push('unnamed');
      return [{ name: role, relationship: role, details }];
    }
    const relationship =
      shorten(person?.relationship, SHORT_MAX_CHARS, () => notes.push('relationship')) ||
      'someone in their life';
    return [{ name, relationship, details }];
  });
  if (named.length === 0) return { context: null, notes: [...notes, 'no_people'] };
  if (named.length > CONTEXT_MAX_PEOPLE) notes.push('people');

  const you = shorten(raw.you, CONTEXT_DETAIL_MAX_CHARS, () => notes.push('you')) || null;
  const parsed = chatgptContextSchema.safeParse({
    about,
    people: named.slice(0, CONTEXT_MAX_PEOPLE),
    you,
  });
  return { context: parsed.success ? parsed.data : null, notes };
}

/** How a link's fallback was used: its people all named, or someone kept by role. */
export type FallbackKind = 'named' | 'unnamed';

/**
 * What a link makes stories from, out of `chatgpt.situations`' answer: the
 * situations it kept, fitted, at most `max`; or, when none fits, its fallback.
 *
 * A fallback with someone given only by their role is used only when every
 * situation left out was `too_thin` (the user's call, 2026-12-07): a note that
 * also had something from the Drop list (health, mental_health, …) is still
 * declined exactly as before. A fallback with everyone named is used as before.
 */
export function situationsFromLink(
  value: {
    situations: readonly RawSituation[];
    fallback: RawSituation | null | undefined;
    skipped?: readonly string[] | null;
  },
  max: number
): {
  returned: number;
  situations: ChatGPTContext[];
  fallback: FallbackKind | null;
  notes: Partial<Record<FitNote, number>>;
} {
  const notes: Partial<Record<FitNote, number>> = {};
  const fit = (list: readonly RawSituation[], options?: { unnamed?: boolean }) =>
    list.flatMap((situation) => {
      const fitted = fitSituation(situation, options);
      for (const note of fitted.notes) notes[note] = (notes[note] ?? 0) + 1;
      return fitted.context ? [fitted.context] : [];
    });
  const returned = value.situations.slice(0, max);
  const situations = fit(returned);
  if (situations.length > 0 || !value.fallback) {
    return { returned: returned.length, situations, fallback: null, notes };
  }
  const skipped = value.skipped ?? [];
  const onlyThin = skipped.length > 0 && skipped.every((code) => code === 'too_thin');
  const [fallback] = fit([value.fallback], { unnamed: onlyThin });
  if (!fallback) return { returned: returned.length, situations: [], fallback: null, notes };
  return {
    returned: returned.length,
    situations: [fallback],
    fallback: fallback.people.some(isUnnamed) ? 'unnamed' : 'named',
    notes,
  };
}

/**
 * `text` trimmed and, if longer than `max`, cut at the last sentence end in
 * its second half, else at the last space, else at `max`. `cut` hears about it.
 */
export function shorten(
  text: string | null | undefined,
  max: number,
  cut: () => void = () => {}
): string {
  const trimmed = (text ?? '').trim();
  if (trimmed.length <= max) return trimmed;
  cut();
  const head = trimmed.slice(0, max);
  const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (sentence >= max / 2) return head.slice(0, sentence + 1).trim();
  // A cut that lands just before a space is already at a word's end.
  if (/\s/.test(trimmed[max])) return head.trim();
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trim();
}
