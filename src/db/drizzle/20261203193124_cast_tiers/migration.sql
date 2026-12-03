CREATE TYPE "cast_tier" AS ENUM('main', 'supporting', 'extra');--> statement-breakpoint
ALTER TABLE "persons" ADD COLUMN "cast_tier" "cast_tier";--> statement-breakpoint
ALTER TABLE "persons" ADD COLUMN "cast_tier_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "cast_judged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "cast_attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "cast_attempted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "idx_storyline_sessions_cast_owed" ON "storyline_sessions" ("ended_at") WHERE "ended_at" IS NOT NULL AND "ending" IS NOT NULL AND "cast_judged_at" IS NULL;