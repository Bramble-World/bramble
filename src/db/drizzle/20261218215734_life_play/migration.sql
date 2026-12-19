-- Fail fast rather than queue behind a long lock on story_turns, turn_choices or storyline_sessions (hot tables).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "age" smallint;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "life_date" date;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "jump_months" smallint;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "life_kind" text;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "outcome" jsonb;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_started_on" date;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_facts" jsonb;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_summaries" jsonb;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_into" text;--> statement-breakpoint
ALTER TABLE "turn_choices" ADD COLUMN "stakes" jsonb;--> statement-breakpoint
ALTER TABLE "turn_choices" ADD COLUMN "roll" jsonb;--> statement-breakpoint
-- A life already started has not moved (no beat could be written before this), so the day it started is the day it is on.
UPDATE "storyline_sessions" SET "life_started_on" = "life_date" WHERE "life_date" IS NOT NULL;
