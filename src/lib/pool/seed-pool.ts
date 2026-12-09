import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { storyTemplates } from '@/db/schema/tables/storyTemplates';
import { SEED_AUDIENCE, SEED_CARDS, SEED_STORIES } from './seeds';

/**
 * Writes the team's seed stories into the pool, by slug. Runs after the
 * migrations on every deploy (`src/db/migrate.ts`), so the pool is never empty.
 *
 * An existing seed's story is replaced, so an edit to its file reaches players
 * who have not started it; copies already started are their own rows.
 *
 * A seed the team pulled after a player's report stays pulled: a redeploy must
 * not put it back. `review-reports --restore` is how it returns, edited or not.
 * So does one retired for the audience (`adult_life`).
 *
 * Who "you" is comes from `SEED_AUDIENCE`, the team's own reading, so a seed is
 * never judged by `story.audience`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function seedPool(db: NodePgDatabase<any>): Promise<number> {
  for (const [slug, content] of Object.entries(SEED_STORIES)) {
    // A seed without a card of its own keeps whatever `judge-story-cards` gave it.
    const card = SEED_CARDS[slug] ?? {};
    const audience = {
      youPronouns: SEED_AUDIENCE[slug]?.youPronouns ?? null,
      audienceCheckedAt: SEED_AUDIENCE[slug] ? new Date() : null,
    };
    await db
      .insert(storyTemplates)
      .values({ origin: 'seed', slug, status: 'ready', content, ...card, ...audience })
      .onConflictDoUpdate({
        target: storyTemplates.slug,
        set: {
          content,
          ...card,
          ...audience,
          status: sql`CASE WHEN ${storyTemplates.reason} IN ('reported', 'adult_life') THEN ${storyTemplates.status} ELSE 'ready'::story_template_status END`,
          updatedAt: new Date(),
        },
      });
  }
  return Object.keys(SEED_STORIES).length;
}
