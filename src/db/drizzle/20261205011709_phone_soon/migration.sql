CREATE TYPE "plan_source" AS ENUM('consequence', 'invite');--> statement-breakpoint
CREATE TYPE "plan_status" AS ENUM('planned', 'accepted', 'declined', 'past');--> statement-breakpoint
CREATE TABLE "plan_people" (
	"plan_id" uuid,
	"person_id" uuid,
	CONSTRAINT "plan_people_pkey" PRIMARY KEY("plan_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"storyline_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_id" uuid NOT NULL,
	"source" "plan_source" NOT NULL,
	"status" "plan_status" NOT NULL,
	"title" text NOT NULL,
	"place" text,
	"note" text,
	"from_person_id" uuid,
	"local_date" date NOT NULL,
	"local_time" text,
	"time_zone" text NOT NULL,
	"approximate" boolean DEFAULT false NOT NULL,
	"starts_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "turn_choices" ADD COLUMN "act" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "time_zone" text;--> statement-breakpoint
CREATE INDEX "idx_plan_people_person" ON "plan_people" ("person_id");--> statement-breakpoint
CREATE INDEX "idx_plans_user_date" ON "plans" ("user_id","local_date");--> statement-breakpoint
CREATE INDEX "idx_plans_session" ON "plans" ("session_id");--> statement-breakpoint
CREATE INDEX "idx_plans_storyline" ON "plans" ("storyline_id");--> statement-breakpoint
CREATE INDEX "idx_plans_turn" ON "plans" ("turn_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_plans_invite_turn" ON "plans" ("turn_id") WHERE "source" = 'invite';--> statement-breakpoint
ALTER TABLE "plan_people" ADD CONSTRAINT "plan_people_plan_id_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plan_people" ADD CONSTRAINT "plan_people_person_id_persons_id_fkey" FOREIGN KEY ("person_id") REFERENCES "persons"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_session_id_storyline_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "storyline_sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_turn_id_story_turns_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "story_turns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_from_person_id_persons_id_fkey" FOREIGN KEY ("from_person_id") REFERENCES "persons"("id") ON DELETE SET NULL;