-- Fail fast rather than queue behind a long lock on storyline_sessions (a hot table).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "twist_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_crises" jsonb;
