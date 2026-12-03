CREATE TYPE "recast_reason" AS ENUM('provider', 'invalid', 'moderation', 'timeout', 'breaker', 'no_cast', 'no_fit', 'off');--> statement-breakpoint
CREATE TYPE "recast_status" AS ENUM('pending', 'running', 'ready', 'used', 'skipped', 'failed', 'expired');--> statement-breakpoint
CREATE TABLE "story_recasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"status" "recast_status" DEFAULT 'pending'::"recast_status" NOT NULL,
	"reason" "recast_reason",
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"attempted_at" timestamp with time zone,
	"content" jsonb,
	"assignments" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_story_recasts_session_template" ON "story_recasts" ("session_id","template_id");--> statement-breakpoint
CREATE INDEX "idx_story_recasts_user" ON "story_recasts" ("user_id");--> statement-breakpoint
CREATE INDEX "idx_story_recasts_template" ON "story_recasts" ("template_id");--> statement-breakpoint
CREATE INDEX "idx_story_recasts_claimable" ON "story_recasts" ("created_at") WHERE "status" in ('pending', 'running');--> statement-breakpoint
ALTER TABLE "story_recasts" ADD CONSTRAINT "story_recasts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_recasts" ADD CONSTRAINT "story_recasts_session_id_storyline_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "storyline_sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_recasts" ADD CONSTRAINT "story_recasts_template_id_story_templates_id_fkey" FOREIGN KEY ("template_id") REFERENCES "story_templates"("id") ON DELETE CASCADE;