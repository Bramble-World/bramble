import { startingBalanceCents } from './balance';
import { createRng, type Rng } from './rng';
import {
  ADULT_NAMES,
  AMBITIONS,
  ELDER_NAMES,
  FAMILY,
  GIFTS,
  MONEY,
  PEER_NAMES,
  TWISTS,
  WHERE,
} from './ingredients';
import {
  BARS,
  RARITIES,
  RARITY_WEIGHTS,
  type Bars,
  type DrawnCastMember,
  type Family,
  type FamilyMember,
  type Fit,
  type Gender,
  type Ingredient,
  type LifeDraw,
  type Pronouns,
  type Rarity,
  type Where,
} from './types';

/**
 * The draw: everything code decides about a dealt life, from one seed. Pure:
 * no database, no clock, no model. The same seed deals the same life.
 *
 * A life's rarity is drawn first, then decides which ingredients it may draw
 * from: a common life is common throughout; a rare one has exactly one rare
 * ingredient; a legendary one has one legendary and one rare. So the tier on
 * the sheet always says what the player is looking at.
 */

/** Where a bar may start: never at an end, so the first decisions can move it either way. */
export const START_MIN = 8;
export const START_MAX = 92;
/** Where a bar starts before anything is dealt. */
export const START_MIDDLE = 50;
/** How far luck alone moves each starting bar, either way. */
export const START_JITTER = 4;

/** How many people a life starts with (the family dealt, plus a best friend, two classmates and a rival). */
export const CAST_MIN = 4;
export const CAST_MAX = 6;

/**
 * How many of all lives start in a big city (`Where.big`), rare hometowns
 * counted: a quarter (the product owner's call, 2026-12-22). Players had
 * dealt life after life in mid-size cities and towns, with only two big
 * cities in the list.
 */
export const BIG_CITY_SHARE = 0.25;

/** How often each gender is dealt, out of 100. */
export const GENDER_WEIGHTS: Record<Gender, number> = { female: 48, male: 48, nonbinary: 4 };

const PRONOUNS: Record<Gender, Pronouns> = { female: 'she', male: 'he', nonbinary: 'they' };

/** The ingredient kinds whose rarity makes a life rare. An ambition is never rare. */
const TIERED = ['where', 'family', 'money', 'gift', 'twist'] as const;
type Tiered = (typeof TIERED)[number];

const POOLS: Record<Tiered, readonly Ingredient[]> = {
  where: WHERE,
  family: FAMILY,
  money: MONEY,
  gift: GIFTS,
  twist: TWISTS,
};

export type DrawOptions = {
  /**
   * Ingredient ids and names already shown in this deal: a re-roll never
   * deals one again while anything else is left to deal.
   */
  avoid?: ReadonlySet<string>;
  /**
   * Ingredient ids that are never dealt here, whatever is left: the hometown
   * and the twist of the life the player lived last (never the same twice
   * running). Unlike `avoid`, this holds across rarities: with nothing else
   * of the tier, one of another tier is dealt instead.
   */
  never?: ReadonlySet<string>;
};

export function drawLife(seed: number, options: DrawOptions = {}): LifeDraw {
  const rng = createRng(seed);
  const avoid = options.avoid ?? new Set<string>();

  const rarity = rng.weighted(RARITIES, (r) => RARITY_WEIGHTS[r]);
  const tiers = tiersFor(rarity, rng);

  const gender = rng.weighted(Object.keys(GENDER_WEIGHTS) as Gender[], (g) => GENDER_WEIGHTS[g]);
  const used = new Set<string>();
  const name = freshName(rng, PEER_NAMES[gender], used, avoid);

  const never = options.never ?? new Set<string>();
  const where = hometown(rng, tiers.where, avoid, never);
  const family = ingredient(rng, FAMILY, tiers.family, avoid);
  const money = ingredient(
    rng,
    MONEY.filter((m) => !family.money || family.money.includes(m.level)),
    tiers.money,
    avoid
  );
  const gift = ingredient(rng, GIFTS, tiers.gift, avoid);
  const twist = ingredient(
    rng,
    TWISTS.filter((t) => fits(t.needs, where, family)),
    tiers.twist,
    avoid,
    never
  );
  const ambition = ingredient(
    rng,
    AMBITIONS.filter((a) => fits(a.needs, where, family)),
    'common',
    avoid
  );

  const cast = [
    ...family.cast.map((member) => familyMember(rng, member, used)),
    peer(rng, 'best friend', anyGender(rng), used),
    ...classmates(rng, used),
    peer(rng, 'rival', anyGender(rng), used),
  ];

  const bars = startingBars([where, family, money, gift, twist, ambition], () =>
    rng.int(-START_JITTER, START_JITTER)
  );

  // Last, so the roll never moves what was drawn before it.
  const balance = startingBalanceCents(money, bars.money, rng.next());

  return {
    seed: seed >>> 0,
    rarity,
    name,
    gender,
    pronouns: PRONOUNS[gender],
    where,
    family,
    money,
    gift,
    twist,
    ambition,
    cast,
    bars,
    startingBalanceCents: balance,
  };
}

/** Everything in a draw a re-roll shouldn't deal again: its ingredients and the character's name. */
export function dealtIds(draw: LifeDraw): string[] {
  return [
    draw.name,
    draw.where.id,
    draw.family.id,
    draw.money.id,
    draw.gift.id,
    draw.twist.id,
    draw.ambition.id,
  ];
}

/**
 * Whether an ingredient makes sense with the place and family dealt with it:
 * a twist about "your dad" needs a dad at home (exactly that relationship: a
 * stepdad is not a dad), one about "this town" needs a town, and one about a
 * family's long history here needs a family that didn't just arrive.
 */
export function fits(needs: Fit | undefined, where: Where, family: Family): boolean {
  if (!needs) return true;
  if (needs.person && !family.cast.some((m) => m.relationship === needs.person)) return false;
  if (needs.place && !needs.place.includes(where.size)) return false;
  if (needs.notPlace?.includes(where.id)) return false;
  if (needs.rooted && family.newcomer) return false;
  if (needs.notFamily?.includes(family.id)) return false;
  return true;
}

/**
 * Where the four bars start: the middle, moved by everything dealt, plus a
 * little luck, kept off the ends. Rich and cold starts high on money and low
 * on happiness because its ingredient says so, not because a model felt like it.
 */
export function startingBars(parts: readonly Ingredient[], jitter: () => number = () => 0): Bars {
  const bars = {} as Bars;
  for (const bar of BARS) {
    const dealt = parts.reduce((sum, part) => sum + (part.bars?.[bar] ?? 0), START_MIDDLE);
    bars[bar] = Math.max(START_MIN, Math.min(START_MAX, Math.round(dealt + jitter())));
  }
  return bars;
}

/** The rarest ingredient in a draw: what the sheet's tier must equal. */
export function rarestOf(parts: readonly Ingredient[]): Rarity {
  return parts.reduce<Rarity>(
    (rarest, part) =>
      RARITIES.indexOf(part.rarity) > RARITIES.indexOf(rarest) ? part.rarity : rarest,
    'common'
  );
}

/**
 * The hometown. A rare or legendary one is drawn from its tier as any
 * ingredient is. An ordinary one is first a big city or not, so big cities are
 * `BIG_CITY_SHARE` of all lives however many places either list holds; within
 * each, every place is as likely as the next.
 */
function hometown(
  rng: Rng,
  rarity: Rarity,
  avoid: ReadonlySet<string>,
  never: ReadonlySet<string>
): Where {
  if (rarity !== 'common') return ingredient(rng, WHERE, rarity, avoid, never);
  const big = rng.next() < BIG_CITY_SHARE / commonHometownOdds();
  const open = (wantBig: boolean) =>
    WHERE.filter((w) => w.rarity === 'common' && !!w.big === wantBig && !never.has(w.id));
  const pool = open(big).length ? open(big) : open(!big);
  // Every ordinary hometown kept out: the whole list, which deals another tier.
  if (!pool.length) return ingredient(rng, WHERE, rarity, avoid, never);
  return ingredient(rng, pool, 'common', avoid);
}

/**
 * How often a life's hometown is an ordinary one, from the rarity weights and
 * how `tiersFor` picks which ingredient makes a life rare. Big cities are all
 * ordinary, so their share of ordinary hometowns is `BIG_CITY_SHARE` over this.
 */
export function commonHometownOdds(): number {
  const total = RARITIES.reduce((sum, r) => sum + RARITY_WEIGHTS[r], 0);
  const has = (tier: Rarity) => TIERED.filter((kind) => POOLS[kind].some((i) => i.rarity === tier));
  const share = (kinds: readonly Tiered[]) => (kinds.includes('where') ? 1 / kinds.length : 0);
  const rareWhere = share(has('rare'));
  const legendaryKinds = has('legendary');
  // A legendary life: the hometown is the legendary one, or else the rare one.
  const legendaryWhere = legendaryKinds.reduce((odds, top) => {
    const second = top === 'where' ? 1 : share(has('rare').filter((kind) => kind !== top));
    return odds + second / legendaryKinds.length;
  }, 0);
  const notCommon =
    (RARITY_WEIGHTS.rare * rareWhere + RARITY_WEIGHTS.legendary * legendaryWhere) / total;
  return 1 - notCommon;
}

function tiersFor(rarity: Rarity, rng: Rng): Record<Tiered, Rarity> {
  const tiers: Record<Tiered, Rarity> = {
    where: 'common',
    family: 'common',
    money: 'common',
    gift: 'common',
    twist: 'common',
  };
  if (rarity === 'common') return tiers;
  const has = (tier: Rarity) => TIERED.filter((kind) => POOLS[kind].some((i) => i.rarity === tier));
  const top = rng.pick(has(rarity));
  tiers[top] = rarity;
  if (rarity === 'legendary') {
    tiers[rng.pick(has('rare').filter((kind) => kind !== top))] = 'rare';
  }
  return tiers;
}

function ingredient<T extends Ingredient>(
  rng: Rng,
  pool: readonly T[],
  rarity: Rarity,
  avoid: ReadonlySet<string>,
  never: ReadonlySet<string> = new Set()
): T {
  if (never.size > 0) {
    // What may never be dealt is taken out first; only a pool with nothing
    // else in it at all deals it again.
    const allowed = pool.filter((item) => !never.has(item.id));
    if (allowed.length > 0 && allowed.length < pool.length) {
      const inTier = allowed.filter((item) => item.rarity === rarity);
      const from = inTier.length ? inTier : allowed;
      const unseen = from.filter((item) => !avoid.has(item.id));
      return rng.weighted(unseen.length ? unseen : from, (item) => item.weight ?? 1);
    }
  }
  const tier = pool.filter((item) => item.rarity === rarity);
  const fresh = tier.filter((item) => !avoid.has(item.id));
  // Everything of this tier has been shown already: deal one again rather than none.
  return rng.weighted(fresh.length ? fresh : tier, (item) => item.weight ?? 1);
}

function freshName(
  rng: Rng,
  names: readonly string[],
  used: Set<string>,
  avoid: ReadonlySet<string> = new Set()
): string {
  const unused = names.filter((n) => !used.has(n));
  const fresh = unused.filter((n) => !avoid.has(n));
  const name = rng.pick(fresh.length ? fresh : unused);
  used.add(name);
  return name;
}

function familyMember(rng: Rng, member: FamilyMember, used: Set<string>): DrawnCastMember {
  const gender = member.gender ?? anyGender(rng);
  const names = { peer: PEER_NAMES, adult: ADULT_NAMES, elder: ELDER_NAMES }[member.age];
  return {
    name: freshName(rng, names[gender], used),
    gender,
    pronouns: PRONOUNS[gender],
    relationship: member.relationship,
  };
}

function peer(rng: Rng, relationship: string, gender: Gender, used: Set<string>): DrawnCastMember {
  return {
    name: freshName(rng, PEER_NAMES[gender], used),
    gender,
    pronouns: PRONOUNS[gender],
    relationship,
  };
}

function anyGender(rng: Rng): Gender {
  return rng.weighted(Object.keys(GENDER_WEIGHTS) as Gender[], (g) => GENDER_WEIGHTS[g]);
}

/**
 * Two people at school the character could fall for, a girl and a boy, in
 * either order, for every character alike. Nothing is dealt about who the
 * character likes: no crush and no orientation. That is the player's to
 * decide, by their first romantic choice in the life (B2).
 */
function classmates(rng: Rng, used: Set<string>): DrawnCastMember[] {
  const genders: Gender[] = rng.next() < 0.5 ? ['female', 'male'] : ['male', 'female'];
  return genders.map((gender) => peer(rng, 'classmate', gender, used));
}
