/**
 * What kind of money a transaction in a life's bank account was (the life
 * game, unit B2c): what tab draws its avatar from. One word from a fixed
 * list, never free text.
 *
 * - An entry an outcome wrote (the money bar moved): the outcome writer's
 *   pick, beside its one-word reason (`moneyCategory`). None given: `other`.
 * - An entry from a bank beat follows the surface: someone in the life is
 *   `person`, a merchant is `shopping`.
 *
 * Only a life's account has categories: the story game's entries are sent
 * exactly as they were.
 */
export const TAB_CATEGORIES = ['home', 'work', 'person', 'shopping', 'health', 'other'] as const;
export type TabCategory = (typeof TAB_CATEGORIES)[number];

/** A stored or written category, or `other` when it is none of them. */
export function tabCategory(value: unknown): TabCategory {
  return (TAB_CATEGORIES as readonly unknown[]).includes(value) ? (value as TabCategory) : 'other';
}

/** The category of an entry in a life's account. */
export function entryCategory(entry: {
  /** Written by an outcome, not a bank beat. */
  fromOutcome?: boolean;
  /** The outcome writer's pick, on an entry an outcome wrote. */
  category?: unknown;
  person: unknown | null;
  merchant: string | null;
}): TabCategory {
  if (entry.fromOutcome) return tabCategory(entry.category);
  if (entry.person) return 'person';
  return entry.merchant ? 'shopping' : 'other';
}
