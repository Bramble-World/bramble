/**
 * Judges each player's current story into cast tiers, once: the start of their
 * cast (unit 2 of the life build), for players `LIFE_STATE` covers. Stories
 * that end from here on are judged by the ending sweep.
 *
 * Prints counts only: nothing about anyone's story.
 *
 *   porter app run bramble -- node dist/scripts/judge-current-casts.js --dry-run
 *   porter app run bramble -- node dist/scripts/judge-current-casts.js --limit 50
 *
 * Safe to run again: a judged story is never judged twice, and one being judged
 * elsewhere is skipped.
 */
import { judgeCurrentCasts } from '@/lib/services/life/cast.backfill';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error('usage: judge-current-casts [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await judgeCurrentCasts({ dryRun, limit });
  console.log(JSON.stringify({ event: 'judge_current_casts', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'judge_current_casts_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
