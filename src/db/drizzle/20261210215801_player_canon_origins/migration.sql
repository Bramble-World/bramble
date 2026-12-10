-- Fail fast rather than queue behind a long lock on storylines (a hot table): each foreign key takes one.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "player_canon" ADD COLUMN "home_storyline_id" uuid;--> statement-breakpoint
ALTER TABLE "player_canon" ADD COLUMN "school_or_work_storyline_id" uuid;--> statement-breakpoint
ALTER TABLE "player_canon_household" ADD COLUMN "storyline_id" uuid;--> statement-breakpoint
-- NOT VALID: no scan under the lock. Every existing row has these columns null, so each passes; new rows are checked as usual.
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_home_storyline_id_storylines_id_fkey" FOREIGN KEY ("home_storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL NOT VALID;--> statement-breakpoint
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_school_or_work_storyline_id_storylines_id_fkey" FOREIGN KEY ("school_or_work_storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL NOT VALID;--> statement-breakpoint
ALTER TABLE "player_canon_household" ADD CONSTRAINT "player_canon_household_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL NOT VALID;