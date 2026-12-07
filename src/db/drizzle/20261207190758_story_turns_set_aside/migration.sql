ALTER TABLE "story_turns" ADD COLUMN "set_aside_at" timestamp with time zone;--> statement-breakpoint
DROP INDEX "idx_story_turns_one_open_per_session";--> statement-breakpoint
CREATE UNIQUE INDEX "idx_story_turns_one_open_per_session" ON "story_turns" ("session_id") WHERE "selected_choice_id" IS NULL AND NOT "is_ending" AND "set_aside_at" IS NULL;