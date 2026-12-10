-- Fail fast rather than queue behind a long lock on storylines (a hot table): each foreign key takes one.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "player_canon" ADD COLUMN "home_storyline_id" uuid;--> statement-breakpoint
ALTER TABLE "player_canon" ADD COLUMN "school_or_work_storyline_id" uuid;--> statement-breakpoint
ALTER TABLE "player_canon_household" ADD COLUMN "storyline_id" uuid;--> statement-breakpoint
-- NOT VALID: no scan under the lock. Every existing row has these columns null, so each passes; new rows are checked as usual.
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_home_storyline_id_storylines_id_fkey" FOREIGN KEY ("home_storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL NOT VALID;--> statement-breakpoint
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_school_or_work_storyline_id_storylines_id_fkey" FOREIGN KEY ("school_or_work_storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL NOT VALID;--> statement-breakpoint
ALTER TABLE "player_canon_household" ADD CONSTRAINT "player_canon_household_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL NOT VALID;--> statement-breakpoint
-- Before this, love_life_storyline_id was set by a story from real life and never cleared when a later story changed the love life, so it can name a partner that story never had. Kept only where that story's cast has the partner; every other row is set to unknown origin, which a story from real life is never told: less, never more. player_canon is one row per player and small.
UPDATE "player_canon" SET "love_life_storyline_id" = NULL
WHERE "love_life_storyline_id" IS NOT NULL
  AND ("partner_person_id" IS NULL OR NOT EXISTS (
    SELECT 1 FROM "characters"
    WHERE "characters"."storyline_id" = "player_canon"."love_life_storyline_id"
      AND "characters"."person_id" = "player_canon"."partner_person_id"
  ));
