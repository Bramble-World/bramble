/**
 * "Your life" for players whose stories ended before it existed (unit 7 of the
 * life build): one model call per player, reading their finished stories'
 * ending pages, sets where their mood and social standing start and a
 * timeline line for each story without one. Only players `LIFE_SCREEN` and
 * `LIFE_STATE` both cover; with either off it does nothing.
 *
 * Prints counts only: nothing about anyone's story.
 *
 *   pnpm exec tsx src/scripts/backfill-life.ts --dry-run
 *   pnpm exec tsx src/scripts/backfill-life.ts --limit 50
 *
 * Safe to run again: a player with stats and every line is skipped without a
 * call, stats already set (by a decision or an earlier run) are never
 * overwritten, and a player whose call or write fails gets nothing written.
 */
import { backfillLife } from '@/lib/services/life/your-life.backfill';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error('usage: backfill-life [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await backfillLife({ dryRun, limit });
  console.log(JSON.stringify({ event: 'backfill_life', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(JSON.stringify({ event: 'backfill_life_failed', as: error?.code ?? 'unknown' }));
  process.exit(1);
});
