CREATE TYPE "standing_source" AS ENUM('consequence', 'backfill');--> statement-breakpoint
CREATE TABLE "person_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"storyline_id" uuid,
	"turn_id" uuid,
	"source" "standing_source" NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_standing_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"storyline_id" uuid,
	"turn_id" uuid,
	"source" "standing_source" NOT NULL,
	"closeness_delta" smallint NOT NULL,
	"trust_delta" smallint NOT NULL,
	"tension_delta" smallint NOT NULL,
	"closeness_after" smallint NOT NULL,
	"trust_after" smallint NOT NULL,
	"tension_after" smallint NOT NULL,
	"line" text,
	"memory" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_person_standing_changes_closeness" CHECK ("closeness_after" BETWEEN 0 AND 100),
	CONSTRAINT "chk_person_standing_changes_trust" CHECK ("trust_after" BETWEEN 0 AND 100),
	CONSTRAINT "chk_person_standing_changes_tension" CHECK ("tension_after" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE TABLE "person_standings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"closeness" smallint NOT NULL,
	"trust" smallint NOT NULL,
	"tension" smallint NOT NULL,
	"line" text,
	"memory" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_person_standings_closeness" CHECK ("closeness" BETWEEN 0 AND 100),
	CONSTRAINT "chk_person_standings_trust" CHECK ("trust" BETWEEN 0 AND 100),
	CONSTRAINT "chk_person_standings_tension" CHECK ("tension" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE INDEX "idx_person_facts_person" ON "person_facts" ("person_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_person_facts_user" ON "person_facts" ("user_id");--> statement-breakpoint
CREATE INDEX "idx_person_standing_changes_person" ON "person_standing_changes" ("person_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_person_standing_changes_user" ON "person_standing_changes" ("user_id");--> statement-breakpoint
CREATE INDEX "idx_person_standing_changes_turn" ON "person_standing_changes" ("turn_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_person_standings_person" ON "person_standings" ("person_id");--> statement-breakpoint
CREATE INDEX "idx_person_standings_user" ON "person_standings" ("user_id");--> statement-breakpoint
ALTER TABLE "person_facts" ADD CONSTRAINT "person_facts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_facts" ADD CONSTRAINT "person_facts_person_id_persons_id_fkey" FOREIGN KEY ("person_id") REFERENCES "persons"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_facts" ADD CONSTRAINT "person_facts_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "person_facts" ADD CONSTRAINT "person_facts_turn_id_story_turns_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "story_turns"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "person_standing_changes" ADD CONSTRAINT "person_standing_changes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_standing_changes" ADD CONSTRAINT "person_standing_changes_person_id_persons_id_fkey" FOREIGN KEY ("person_id") REFERENCES "persons"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_standing_changes" ADD CONSTRAINT "person_standing_changes_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "person_standing_changes" ADD CONSTRAINT "person_standing_changes_turn_id_story_turns_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "story_turns"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "person_standings" ADD CONSTRAINT "person_standings_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_standings" ADD CONSTRAINT "person_standings_person_id_persons_id_fkey" FOREIGN KEY ("person_id") REFERENCES "persons"("id") ON DELETE CASCADE;