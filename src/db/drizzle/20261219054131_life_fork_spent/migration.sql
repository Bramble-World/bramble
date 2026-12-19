-- Fail fast rather than queue behind a long lock (story_turns is hot). The
-- column is nullable, so this rewrites nothing.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "life_fork_spent" boolean;
