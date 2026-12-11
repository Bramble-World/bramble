-- Fail fast rather than queue behind a long lock on story_turns (a hot table).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "story_turns" ADD COLUMN "blocked_by_character_id" uuid;--> statement-breakpoint
-- NOT VALID: no scan of the existing rows under the lock. Every one of them is null, so each passes; new rows are checked as usual. Never validated here.
ALTER TABLE "story_turns" ADD CONSTRAINT "story_turns_blocked_by_character_id_characters_id_fkey" FOREIGN KEY ("blocked_by_character_id") REFERENCES "characters"("id") ON DELETE SET NULL NOT VALID;
