/**
 * The reader's canon for players whose stories ended before it existed: one
 * model call per player, reading their finished stories' ending pages and who
 * they met in each, sets their love life, home, household and school or work,
 * each only where it's still unknown. Every live player; two runs at once never
 * backfill the same player (a lease per player).
 *
 * Prints counts only: nothing about anyone's story or life.
 *
 *   pnpm exec tsx src/scripts/backfill-player-canon.ts --dry-run
 *   pnpm exec tsx src/scripts/backfill-player-canon.ts --limit 50
 *
 * Safe to run again: a player already backfilled is skipped without a call,
 * facts the consequence step has set are never overwritten, and a player
 * whose call or write fails gets nothing written.
 */
import { backfillCanon } from '@/lib/services/life/canon.backfill';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error('usage: backfill-player-canon [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await backfillCanon({ dryRun, limit });
  console.log(JSON.stringify({ event: 'backfill_player_canon', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'backfill_player_canon_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
