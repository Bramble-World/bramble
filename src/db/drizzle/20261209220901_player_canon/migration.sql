-- Fail fast rather than queue behind a long lock on users, persons or storylines (hot tables).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "canon_relationship" AS ENUM('single', 'seeing_someone', 'together');--> statement-breakpoint
CREATE TABLE "player_canon" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"relationship" "canon_relationship",
	"partner_person_id" uuid,
	"love_life_storyline_id" uuid,
	"home" text,
	"school_or_work" text,
	"backfilled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_player_canon_partner" CHECK ("partner_person_id" IS NULL OR "relationship" IN ('seeing_someone', 'together'))
);
--> statement-breakpoint
CREATE TABLE "player_canon_household" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_player_canon_user" ON "player_canon" ("user_id");--> statement-breakpoint
CREATE INDEX "idx_player_canon_partner" ON "player_canon" ("partner_person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_player_canon_household_person" ON "player_canon_household" ("user_id","person_id");--> statement-breakpoint
CREATE INDEX "idx_player_canon_household_person_id" ON "player_canon_household" ("person_id");--> statement-breakpoint
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_partner_person_id_persons_id_fkey" FOREIGN KEY ("partner_person_id") REFERENCES "persons"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "player_canon" ADD CONSTRAINT "player_canon_love_life_storyline_id_storylines_id_fkey" FOREIGN KEY ("love_life_storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "player_canon_household" ADD CONSTRAINT "player_canon_household_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "player_canon_household" ADD CONSTRAINT "player_canon_household_person_id_persons_id_fkey" FOREIGN KEY ("person_id") REFERENCES "persons"("id") ON DELETE CASCADE;