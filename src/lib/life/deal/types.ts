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

/**
 * The most a fact on a life's card may be (family, money, gift, ambition):
 * the card is one line a fact (the design's ruling, unit B2c). Every
 * ingredient's `label` is written to fit; `sheetFrom` holds it there.
 */
export const FACT_LABEL_MAX = 60;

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

export const PLACE_SIZES = ['city', 'suburb', 'town'] as const;
export type PlaceSize = (typeof PLACE_SIZES)[number];

/**
 * What an ingredient needs of the rest of the draw to make sense in it. All
 * that are given must hold (`fits` in `draw.ts`).
 */
export type Fit = {
  /** Someone it is about, who must be in the family dealt: their `relationship`, exactly. */
  person?: string;
  /** The sizes of place it can happen in ("this town" is not a big city). */
  place?: readonly PlaceSize[];
  /** The family must have been here for years: not one that just arrived (`Family.newcomer`). */
  rooted?: true;
  /** Places it must not be said of, by id, whatever their size. */
  notPlace?: readonly string[];
  /** Family ids it contradicts. */
  notFamily?: readonly string[];
};

/** Where the life starts: a real place in the United States. */
export type Where = Ingredient & {
  city: string;
  /** The state's two-letter code. */
  state: string;
  /** How big a place it is: what a twist or an ambition may need (`Fit.place`). */
  size: PlaceSize;
  /**
   * One of the country's big cities (always a `city` in size): dealt as
   * `BIG_CITY_SHARE` of all lives, whatever the size of the list (`draw.ts`).
   */
  big?: true;
  /** What kind of place it is, for the writer. Neutral or fond, never unflattering. */
  kind: string;
};

/** Who's at home, and so who of the family is in the starting cast (one to three people). */
export type Family = Ingredient & {
  /** The set-up, in plain words, for the sheet's card: at most `FACT_LABEL_MAX` characters. */
  label: string;
  /** The same set-up in full, for the writer, when the card's words leave something out. */
  detail?: string;
  /** The family members cast: what each is to the character, and their gender (null: drawn). */
  cast: readonly FamilyMember[];
  /**
   * The money backgrounds this home could have, by level. Absent: any. A
   * single mom working two jobs is not well off; a TV host is not scraping by.
   */
  money?: readonly MoneyLevel[];
  /** The family only just came to this place, so nothing here goes back generations for them. */
  newcomer?: true;
};

/** One of the family in the starting cast. */
export type FamilyMember = {
  /** What they are to the character: "mom", "older brother", "grandma". */
  relationship: string;
  /** Null when it's drawn (a cousin). */
  gender: Gender | null;
  /** Which names fit them: someone the character's age, a parent's, or a grandparent's. */
  age: 'peer' | 'adult' | 'elder';
  /**
   * How many years older than the character they are, when the family's own
   * words say something the relationship alone doesn't (a sister who got
   * custody at nineteen is no teenager). Otherwise `dealtCast` reads the
   * relationship.
   */
  yearsOlder?: number;
};

export const MONEY_LEVELS = ['poor', 'modest', 'comfortable', 'rich', 'fallen'] as const;
/** How much money a background means. `fallen`: there was money, and it is gone. */
export type MoneyLevel = (typeof MONEY_LEVELS)[number];

/**
 * `label` is what the life's card shows: at most `FACT_LABEL_MAX` characters.
 * `detail` is the same thing in full, for the writer, when the label leaves
 * something out.
 */
export type Money = Ingredient & { label: string; detail?: string; level: MoneyLevel };
export type Gift = Ingredient & { label: string; detail?: string };
/** The scandal engine: what's waiting to come out. Never known in full at 16. */
export type Twist = Ingredient & {
  label: string;
  /** What it needs of the family and the place dealt with it. Absent: fits any. */
  needs?: Fit;
  /** What the player is shown in its place: one lowercase line that gives nothing away. */
  tease: string;
  /** How a writer would give it away in a part the player is shown: whole-word patterns. */
  tells: readonly RegExp[];
};
/** What the ending judges the life against. */
export type Ambition = Ingredient & { label: string; detail?: string; needs?: Fit };

/** Someone in the starting cast, as drawn: the writer adds who they are. */
export type DrawnCastMember = {
  name: string;
  gender: Gender;
  pronouns: Pronouns;
  /** What they are to the character: "mom", "older brother", "best friend", "classmate", "rival". */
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
