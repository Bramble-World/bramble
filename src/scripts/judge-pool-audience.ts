/**
 * Audits the ready stories for Bramble's audience (`story.audience`): retires
 * any whose premise hands the player adult-only life (`status: rejected`,
 * `reason: adult_life`), and records who "you" is written as
 * (`story_templates.you_pronouns`), so a story written for a girl or a boy is
 * offered only to players it fits. Covers the pool, seeds and players' own
 * stories from ChatGPT (retired for adult life like the rest, never for who
 * "you" is: they're only ever theirs). Stories ready from here on are judged by
 * the pool job, and seeds carry their own verdict (`SEED_AUDIENCE`).
 *
 * Prints counts only: nothing about any story.
 *
 *   porter app run bramble -- node dist/scripts/judge-pool-audience.js --dry-run
 *   porter app run bramble -- node dist/scripts/judge-pool-audience.js --limit 50
 *   porter app run bramble -- node dist/scripts/judge-pool-audience.js
 *
 * `--dry-run` judges the same stories and writes nothing, so it says what a
 * real run would retire (it does call the model; add `--limit` to sample).
 * Safe to run again: a judged story is never judged twice.
 */
import { judgePoolAudience } from '@/lib/services/pool/audience.service';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error('usage: judge-pool-audience [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await judgePoolAudience({ dryRun, limit });
  console.log(JSON.stringify({ event: 'judge_pool_audience', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'judge_pool_audience_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
