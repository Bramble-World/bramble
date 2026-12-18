/**
 * The deal's randomness: a small seeded generator, so a draw is a pure
 * function of its seed. The same seed always deals the same life, on any
 * machine, which is what makes the draw testable and a dealt sheet
 * reproducible from the seed kept beside it (`life_deals.seed`).
 *
 * Not for anything secret: mulberry32 is fast and well spread, nothing more.
 */
export type Rng = {
  /** A float in [0, 1). */
  next(): number;
  /** A whole number from `min` to `max`, both included. */
  int(min: number, max: number): number;
  /** One of `items`, each as likely as the next. */
  pick<T>(items: readonly T[]): T;
  /** One of `items`, as likely as its weight says. Zero and negative weights never win. */
  weighted<T>(items: readonly T[], weight: (item: T) => number): T;
};

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) throw new Error('Nothing to pick from');
    return items[Math.floor(next() * items.length)];
  };
  const weighted = <T>(items: readonly T[], weight: (item: T) => number): T => {
    const weights = items.map((item) => Math.max(0, weight(item)));
    const total = weights.reduce((sum, w) => sum + w, 0);
    if (total <= 0) throw new Error('Nothing with any weight to pick from');
    let at = next() * total;
    for (const [i, w] of weights.entries()) {
      at -= w;
      if (at < 0) return items[i];
    }
    // Only reachable through float rounding at the very top of the range.
    return items[weights.findLastIndex((w) => w > 0)];
  };
  return { next, int, pick, weighted };
}

/** A fresh seed for a new deal: any unsigned 32-bit number. */
export function newSeed(): number {
  return Math.floor(Math.random() * 4294967296) >>> 0;
}
