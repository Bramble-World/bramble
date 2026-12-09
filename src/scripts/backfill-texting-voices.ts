/**
 * Texting profiles for what came before them (2026-12-09): the pool's ready
 * stories whose cast has none (one model call per story), and the people in
 * players' stories who have none (one call per story, for everyone in it still
 * without one). Seeds are written by hand in the repo, so never here. The beat
 * writer gives anyone it meets without one a profile anyway, after the beat;
 * this does the rest at once. `voice.texting`: low effort, at flex.
 *
 * Prints counts only: never a name or a word of a profile.
 *
 *   porter app run bramble -- node dist/scripts/backfill-texting-voices.js --dry-run
 *   porter app run bramble -- node dist/scripts/backfill-texting-voices.js --limit 50
 *
 * `--limit N` is the most calls in a run, pool stories first. Safe to run
 * again: a template or person with a profile is never called for or changed,
 * and one whose call fails is left for the next run.
 */
import { backfillTextingVoices } from '@/lib/services/persons/texting-voices.service';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  const known = args.every((arg, i) => arg === '--dry-run' || arg === '--limit' || i === at + 1);
  if (
    !known ||
    (at >= 0 && at + 1 >= args.length) ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
  ) {
    console.error('usage: backfill-texting-voices [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await backfillTextingVoices({ dryRun, limit });
  console.log(JSON.stringify({ event: 'backfill_texting_voices', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'backfill_texting_voices_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
