-- Fail fast rather than queue behind a long lock on turn_choices (a hot table).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "turn_choices" ADD COLUMN "typed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- NOT VALID: no scan of the existing rows under the lock. Every one of them has typed = false, so each passes; new rows are checked as usual. Never validated here.
ALTER TABLE "turn_choices" ADD CONSTRAINT "chk_turn_choices_typed" CHECK (NOT "typed" OR ("reply" IS NOT NULL AND "act" IS NULL)) NOT VALID;
