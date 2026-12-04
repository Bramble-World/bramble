CREATE TYPE "life_source" AS ENUM('consequence', 'ending', 'backfill');--> statement-breakpoint
CREATE TABLE "life_story_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"line" text,
	"source" "life_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_life" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"mood" smallint NOT NULL,
	"social" smallint NOT NULL,
	"settled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" "life_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_player_life_mood" CHECK ("mood" BETWEEN 0 AND 100),
	CONSTRAINT "chk_player_life_social" CHECK ("social" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE TABLE "player_life_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"storyline_id" uuid,
	"session_id" uuid,
	"turn_id" uuid,
	"mood_delta" smallint NOT NULL,
	"social_delta" smallint NOT NULL,
	"mood_after" smallint NOT NULL,
	"social_after" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_player_life_changes_mood" CHECK ("mood_after" BETWEEN 0 AND 100),
	CONSTRAINT "chk_player_life_changes_social" CHECK ("social_after" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_life_story_lines_session" ON "life_story_lines" ("session_id");--> statement-breakpoint
CREATE INDEX "idx_life_story_lines_user" ON "life_story_lines" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_player_life_user" ON "player_life" ("user_id");--> statement-breakpoint
CREATE INDEX "idx_player_life_changes_user" ON "player_life_changes" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_player_life_changes_storyline" ON "player_life_changes" ("storyline_id");--> statement-breakpoint
CREATE INDEX "idx_player_life_changes_session" ON "player_life_changes" ("session_id");--> statement-breakpoint
CREATE INDEX "idx_player_life_changes_turn" ON "player_life_changes" ("turn_id");--> statement-breakpoint
ALTER TABLE "life_story_lines" ADD CONSTRAINT "life_story_lines_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "life_story_lines" ADD CONSTRAINT "life_story_lines_session_id_storyline_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "storyline_sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "player_life" ADD CONSTRAINT "player_life_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD CONSTRAINT "player_life_changes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD CONSTRAINT "player_life_changes_storyline_id_storylines_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storylines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD CONSTRAINT "player_life_changes_session_id_storyline_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "storyline_sessions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "player_life_changes" ADD CONSTRAINT "player_life_changes_turn_id_story_turns_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "story_turns"("id") ON DELETE SET NULL;