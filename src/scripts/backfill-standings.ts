/**
 * Starts the people in players' ChatGPT stories (their real people) from what
 * has already happened in them: life state for the choices made before it was
 * recorded (unit 1 of the life build, PR 2), for the players `LIFE_STATE`
 * covers. Only ChatGPT stories are read, oldest first per player, one model
 * call per story. Run once, right after `LIFE_STATE` is switched on for them:
 * from then on the consequence step records every decision.
 *
 * Prints counts only: never a name or anything from anyone's story.
 *
 *   porter app run bramble -- node dist/scripts/backfill-standings.js --before 2026-12-05T15:00:00Z --dry-run
 *   porter app run bramble -- node dist/scripts/backfill-standings.js --before 2026-12-05T15:00:00Z --limit 50
 *
 * `--before` is required: when `LIFE_STATE` was switched on for these players.
 * Only choices whose consequences settled before it are read (earlier for a
 * player whose decisions were already recorded live); everything after was, or
 * will be, recorded by the consequence step.
 *
 * Safe to run again: a story is read once, one being read elsewhere is skipped,
 * and a standing the consequence step has changed is never touched.
 */
import { backfillCurrentStandings } from '@/lib/services/life/standings.backfill';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const valueOf = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const limitArg = valueOf('--limit');
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  const beforeArg = valueOf('--before');
  const before = beforeArg ? new Date(beforeArg) : null;
  const values = new Set(
    ['--limit', '--before'].map((f) => args.indexOf(f) + 1).filter((i) => i > 0)
  );
  const known = args.every(
    (arg, i) => arg === '--dry-run' || arg === '--limit' || arg === '--before' || values.has(i)
  );
  if (
    !known ||
    !before ||
    Number.isNaN(before.getTime()) ||
    before.getTime() > Date.now() ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
  ) {
    console.error('usage: backfill-standings --before <ISO time> [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await backfillCurrentStandings({ before, dryRun, limit });
  console.log(
    JSON.stringify({ event: 'backfill_standings', dryRun, before: before.toISOString(), ...result })
  );
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'backfill_standings_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
