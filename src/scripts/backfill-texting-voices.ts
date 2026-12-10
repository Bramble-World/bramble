/**
 * Texting profiles for what came before them (2026-12-09): the pool's ready
 * stories whose cast has none (one model call per story), and the people in
 * players' stories who have none (one call per story, for everyone in it still
 * without one). Seeds are written by hand in the repo, so never here. The beat
 * writer gives anyone it meets without one a profile anyway, after the beat;
 * this does the rest at once. `voice.texting`: low effort, at flex.
 *
 * It also rewrites, from themselves, the profiles of pool templates and people
 * written before the current rules (`TEXTING_VERSION`, 2026-12-10), so new
 * copies of an old template don't each pay for a rewrite after their first
 * beat. The dry run counts fills and rewrites apart (`fills`, `rewrites`).
 *
 * Prints counts only: never a name or a word of a profile.
 *
 *   porter app run bramble -- node dist/scripts/backfill-texting-voices.js --dry-run
 *   porter app run bramble -- node dist/scripts/backfill-texting-voices.js --limit 50
 *
 * `--limit N` is the most calls in a run, pool stories first. Safe to run
 * again: a template or person with a current profile is never called for or changed,
 * and one whose call fails is left for the next run.
 */
import { backfillTextingVoices } from '@/lib/services/persons/texting-voices.service';
import { parseBackfillArgs } from './backfill-texting-voices.args';

async function main() {
  const args = parseBackfillArgs(process.argv.slice(2));
  if ('error' in args) {
    console.error(`backfill-texting-voices: ${args.error}`);
    console.error('usage: backfill-texting-voices [--dry-run] [--limit N]');
    process.exit(2);
  }
  const { dryRun, limit } = args;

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
