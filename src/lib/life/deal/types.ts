/**
 * What a life is dealt from (the life game, unit B1): hand-written ingredients
 * with weights, combined by a seeded draw (`draw.ts`), then written up into a
 * life sheet by one model call (`life.deal`).
 *
 * Content rules for every ingredient here, which the tests hold:
 * - The character is 16 when the life starts. Nothing sexualises them or
 *   anyone under 18, and no ingredient is about self-harm or eating disorders.
 * - Settings are in the United States. Real places are fine as settings.
 * - Employers, brands and anyone in a scandal are invented. Never a real person.
 */

/** The four bars a life is scored on. Each 0–100, never shown as a number. */
export const BARS = ['happiness', 'health', 'money', 'reputation'] as const;
export type Bar = (typeof BARS)[number];
export type Bars = Record<Bar, number>;

/** How rare a life is. Most are common; a few are rare; legendary hardly ever. */
export const RARITIES = ['common', 'rare', 'legendary'] as const;
export type Rarity = (typeof RARITIES)[number];

/** How often each tier is dealt, out of 100. One place, so it can be tuned. */
export const RARITY_WEIGHTS: Record<Rarity, number> = { common: 74, rare: 21, legendary: 5 };

export const GENDERS = ['female', 'male', 'nonbinary'] as const;
export type Gender = (typeof GENDERS)[number];
export type Pronouns = 'she' | 'he' | 'they';

/** What every ingredient has: a stable id, how rare it is, and how it moves the starting bars. */
export type Ingredient = {
  /** Stable: kept on the sheet, so renaming one orphans dealt lives' ids. */
  id: string;
  rarity: Rarity;
  /** How likely within its rarity, 1 by default. */
  weight?: number;
  /** What it adds to or takes from the starting bars (from the middle, 50). */
  bars?: Partial<Bars>;
};

/** Where the life starts: a real place in the United States. */
export type Where = Ingredient & {
  city: string;
  /** The state's two-letter code. */
  state: string;
  /** What kind of place it is, for the writer. */
  kind: string;
};

/** Who's at home, and so who of the family is in the starting cast (one to three people). */
export type Family = Ingredient & {
  /** The set-up, in plain words, for the writer and the sheet. */
  label: string;
  /** The family members cast: what each is to the character, and their gender (null: drawn). */
  cast: readonly FamilyMember[];
};

/** One of the family in the starting cast. */
export type FamilyMember = {
  /** What they are to the character: "mom", "older brother", "grandma". */
  relationship: string;
  /** Null when it's drawn (a cousin). */
  gender: Gender | null;
  /** Which names fit them: someone the character's age, a parent's, or a grandparent's. */
  age: 'peer' | 'adult' | 'elder';
};

export type Money = Ingredient & { label: string };
export type Gift = Ingredient & { label: string };
/** The scandal engine: what's waiting to come out. Never known in full at 16. */
export type Twist = Ingredient & {
  label: string;
  /**
   * Someone the twist is about, who must be in the family dealt with it: part
   * of a family member's `relationship` ("dad", "mom"). Absent: fits any family.
   */
  needs?: string;
};
/** What the ending judges the life against. */
export type Ambition = Ingredient & { label: string };

/** Someone in the starting cast, as drawn: the writer adds who they are. */
export type DrawnCastMember = {
  name: string;
  gender: Gender;
  pronouns: Pronouns;
  /** What they are to the character: "mom", "older brother", "best friend", "crush", "rival". */
  relationship: string;
};

/** Everything code decides about a life, before any model writes a word. */
export type LifeDraw = {
  seed: number;
  rarity: Rarity;
  name: string;
  gender: Gender;
  pronouns: Pronouns;
  where: Where;
  family: Family;
  money: Money;
  gift: Gift;
  twist: Twist;
  ambition: Ambition;
  cast: DrawnCastMember[];
  /** Where the four bars start, each within `START_MIN`–`START_MAX`. */
  bars: Bars;
  /** What the life's bank account opens with (`balance.ts`), in cents, never negative. */
  startingBalanceCents: number;
};
