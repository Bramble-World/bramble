ALTER TABLE "story_turns" ADD COLUMN "episode" smallint;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "ends_episode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "episode_hook" text;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "episodic" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story_turns" ADD CONSTRAINT "chk_story_turns_ends_episode" CHECK (NOT "ends_episode" OR ("episode" IS NOT NULL AND NOT "is_ending"));