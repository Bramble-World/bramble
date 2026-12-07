ALTER TYPE "next_pick_reason" ADD VALUE 'resume';--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "shelved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "shelved_episode" smallint;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "resumed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "dropped_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "idx_storyline_sessions_shelved" ON "storyline_sessions" ("user_id","shelved_at") WHERE "shelved_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD CONSTRAINT "storyline_sessions_shelved_not_ended" CHECK ("shelved_at" IS NULL OR "ended_at" IS NULL);