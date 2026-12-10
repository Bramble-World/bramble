/**
 * `backfill-texting-voices`'s arguments: `--dry-run` and `--limit N`, nothing
 * else. Anything it doesn't know (a typo, a stray value, `--limit` twice or
 * without a whole number of at least 1) is refused, so a mistyped run never
 * becomes an unbounded one.
 */
export type BackfillArgs = { dryRun: boolean; limit: number | undefined };

export function parseBackfillArgs(args: string[]): BackfillArgs | { error: string } {
  let dryRun = false;
  let limit: number | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run' && !dryRun) {
      dryRun = true;
    } else if (arg === '--limit' && limit === undefined) {
      const value = args[i + 1];
      const n = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(n) || n < 1) return { error: '--limit needs a whole number >= 1' };
      limit = n;
      i += 1;
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  return { dryRun, limit };
}
