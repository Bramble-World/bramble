/**
 * Starts the people in each player's current story from what has already
 * happened in it: life state for the choices made before it was recorded (unit
 * 1 of the life build, PR 2), for the players `LIFE_STATE` covers. One model
 * call per story. Run once, right after `LIFE_STATE` is switched on for them:
 * from then on the consequence step records every decision.
 *
 * Prints counts only: never a name or anything from anyone's story.
 *
 *   porter app run bramble -- node dist/scripts/backfill-standings.js --dry-run
 *   porter app run bramble -- node dist/scripts/backfill-standings.js --limit 50
 *
 * Safe to run again: a story is read once, one being read elsewhere is skipped,
 * and a standing already recorded is never touched.
 */
import { backfillCurrentStandings } from '@/lib/services/life/standings.backfill';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  const known = args.every(
    (arg, i) => arg === '--dry-run' || arg === '--limit' || (at >= 0 && i === at + 1)
  );
  if (!known || (limit !== undefined && (!Number.isInteger(limit) || limit < 1))) {
    console.error('usage: backfill-standings [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await backfillCurrentStandings({ dryRun, limit });
  console.log(JSON.stringify({ event: 'backfill_standings', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'backfill_standings_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
