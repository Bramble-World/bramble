-- Fail fast rather than queue behind a long lock on story_turns (a hot table).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "consequence_forgiven" integer DEFAULT 0 NOT NULL;
