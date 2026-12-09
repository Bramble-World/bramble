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
 * `--dry-run` judges and writes nothing, so it says what a real run would
 * retire (it does call the model); with `--limit` it judges a random sample.
 * Anything it doesn't understand stops it before it starts. Safe to run again:
 * a judged story is never judged twice. It waits and tries again on the
 * provider's 429s.
 */
import { judgePoolAudience, parseAudienceArgs } from '@/lib/services/pool/audience.service';

async function main() {
  const args = parseAudienceArgs(process.argv.slice(2));
  if (!args) {
    console.error('usage: judge-pool-audience [--dry-run] [--limit N | --limit=N]');
    process.exit(2);
  }

  const result = await judgePoolAudience(args);
  console.log(JSON.stringify({ event: 'judge_pool_audience', dryRun: args.dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'judge_pool_audience_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
