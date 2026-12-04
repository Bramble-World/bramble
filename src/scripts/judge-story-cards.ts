/**
 * Judges a card (weight and teaser, `story.card`) for every ready story that
 * has none: the pool and ChatGPT stories written before the storyteller
 * (unit 6 of the life build). Stories ready from here on are judged by the
 * pool job, and seeds carry their own (`SEED_CARDS`).
 *
 * Prints counts only: nothing about any story.
 *
 *   porter app run bramble -- node dist/scripts/judge-story-cards.js --dry-run
 *   porter app run bramble -- node dist/scripts/judge-story-cards.js --limit 50
 *
 * `--dry-run` counts what's owed and calls no model. Safe to run again: a
 * story with a card is never judged twice.
 */
import { judgeStoryCards } from '@/lib/services/pool/card.service';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const at = args.indexOf('--limit');
  const limit = at >= 0 ? Number(args[at + 1]) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error('usage: judge-story-cards [--dry-run] [--limit N]');
    process.exit(2);
  }

  const result = await judgeStoryCards({ dryRun, limit });
  console.log(JSON.stringify({ event: 'judge_story_cards', dryRun, ...result }));
  process.exit(0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'judge_story_cards_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
