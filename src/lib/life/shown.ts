import { isRoleName } from '@/lib/people/role-name';

/**
 * What of a player's life state the beat writer may be shown. Pure.
 *
 * Standings are written by the consequence step, which sees the whole story,
 * so a line, memory or fact can name someone the reader hasn't met yet. The
 * writer only plays what the reader has reached: anything naming someone not
 * yet on the page is left out (`withoutUnmet`), the rest of that person's
 * standing kept.
 */

/**
 * A person's first name, as a story's text would use it. Someone known only by
 * their role ("a guy from class", role-name.ts) is that whole role, never "a".
 */
export function firstName(name: string): string {
  if (isRoleName(name)) return name.trim();
  return name.trim().split(/\s+/)[0] ?? '';
}

/** Whether `text` names `name` as a whole word, in any case. */
export function names(text: string, name: string): boolean {
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}($|[^\\p{L}\\p{N}_])`, 'iu').test(text);
}

/**
 * The first names that mark a spoiler: people in the story the reader hasn't
 * met. A name a met person shares can't be told apart, so it isn't one.
 */
export function unmetNames(
  everyone: readonly { name: string; isSelf: boolean }[],
  met: readonly { name: string }[]
): string[] {
  const metNames = new Set(met.map((c) => firstName(c.name).toLowerCase()));
  const unmet = new Set<string>();
  for (const person of everyone) {
    if (person.isSelf) continue;
    const first = firstName(person.name);
    if (first && !metNames.has(first.toLowerCase())) unmet.add(first);
  }
  return [...unmet];
}

/** The words of a standing, without any that name someone in `unmet`. */
export function withoutUnmet<
  T extends { line: string | null; memory: string | null; facts: string[] },
>(words: T, unmet: readonly string[]): T {
  if (unmet.length === 0) return words;
  const clean = (text: string) => !unmet.some((name) => names(text, name));
  return {
    ...words,
    line: words.line !== null && clean(words.line) ? words.line : null,
    memory: words.memory !== null && clean(words.memory) ? words.memory : null,
    facts: words.facts.filter(clean),
  };
}

/**
 * An error's code for a log line. Drizzle wraps a Postgres error, whose code
 * is on its cause; never the message, which can carry the story.
 */
export function failureCode(error: unknown): string {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : 'unknown';
}
