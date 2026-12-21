-- The life game, unit B3 (stage ends, deaths in the cast, the end of a life).
-- Fail fast rather than queue behind a long lock (story_turns and
-- storyline_sessions are hot). Every column is nullable with no default, so
-- nothing is rewritten; the push_sends check is replaced in one statement and
-- validated against a small table.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "died_at_age" integer;--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "died_on" date;--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "life_marks" jsonb;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_final_age" smallint;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_end" jsonb;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_ending" jsonb;--> statement-breakpoint
ALTER TABLE "push_sends" DROP CONSTRAINT "chk_push_sends_kind", ADD CONSTRAINT "chk_push_sends_kind" CHECK ("kind" IN ('battery_back', 'story_waiting', 'reply_arrived', 'duet_moved', 'life_waiting'));