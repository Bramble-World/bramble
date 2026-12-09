-- Fail fast rather than queue behind a long lock on story_turns (a hot table).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "push_held_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "push_held_message" jsonb;--> statement-breakpoint
CREATE INDEX "idx_story_turns_push_held" ON "story_turns" ("push_held_until") WHERE "push_held_until" IS NOT NULL;