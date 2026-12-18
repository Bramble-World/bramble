-- Fail fast rather than queue behind a long lock on storyline_sessions or storylines (hot tables).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "life_source" ADD VALUE 'deal';--> statement-breakpoint
CREATE TABLE "life_deals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"sheet" jsonb NOT NULL,
	"seed" bigint NOT NULL,
	"seen" text[] DEFAULT '{}'::text[] NOT NULL,
	"rerolls_used" smallint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"storyline_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_life_deals_rerolls" CHECK ("rerolls_used" BETWEEN 0 AND 2)
);
--> statement-breakpoint
ALTER TABLE "player_life" ADD COLUMN "happiness" smallint;--> statement-breakpoint
ALTER TABLE "player_life" ADD COLUMN "health" smallint;--> statement-breakpoint
ALTER TABLE "player_life" ADD COLUMN "money" smallint;--> statement-breakpoint
ALTER TABLE "player_life" ADD COLUMN "reputation" smallint;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD COLUMN "happiness_delta" smallint;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD COLUMN "health_delta" smallint;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD COLUMN "money_delta" smallint;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD COLUMN "reputation_delta" smallint;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "age" smallint;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "stage" smallint;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_date" date;--> statement-breakpoint
ALTER TABLE "storylines" ADD COLUMN "life_sheet" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_life_deals_open" ON "life_deals" ("user_id") WHERE "started_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_life_deals_user" ON "life_deals" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_life_deals_storyline" ON "life_deals" ("storyline_id");--> statement-breakpoint
ALTER TABLE "life_deals" ADD CONSTRAINT "life_deals_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "life_deals" ADD CONSTRAINT "life_deals_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL;--> statement-breakpoint
-- NOT VALID: no scan of the existing rows under the lock. Every one of them is null in these columns, so each passes; new rows are checked as usual. Never validated here.
ALTER TABLE "player_life" ADD CONSTRAINT "chk_player_life_happiness" CHECK ("happiness" BETWEEN 0 AND 100) NOT VALID;--> statement-breakpoint
ALTER TABLE "player_life" ADD CONSTRAINT "chk_player_life_health" CHECK ("health" BETWEEN 0 AND 100) NOT VALID;--> statement-breakpoint
ALTER TABLE "player_life" ADD CONSTRAINT "chk_player_life_money" CHECK ("money" BETWEEN 0 AND 100) NOT VALID;--> statement-breakpoint
ALTER TABLE "player_life" ADD CONSTRAINT "chk_player_life_reputation" CHECK ("reputation" BETWEEN 0 AND 100) NOT VALID;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD CONSTRAINT "chk_storyline_sessions_life_clock" CHECK (("age" IS NULL AND "stage" IS NULL AND "life_date" IS NULL) OR ("age" >= 16 AND "stage" BETWEEN 1 AND 6 AND "life_date" IS NOT NULL)) NOT VALID;