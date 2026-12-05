CREATE TYPE "next_pick_reason" AS ENUM('chatgpt', 'duet', 'repair', 'relief', 'twist', 'fit', 'deck');--> statement-breakpoint
CREATE TYPE "story_weight" AS ENUM('light', 'twist', 'heavy');--> statement-breakpoint
ALTER TABLE "story_recasts" ADD COLUMN "teaser" text;--> statement-breakpoint
ALTER TABLE "story_templates" ADD COLUMN "weight" "story_weight";--> statement-breakpoint
ALTER TABLE "story_templates" ADD COLUMN "teaser" text;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "next_pick_reason" "next_pick_reason";--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "next_focus_person_id" uuid;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "next_avoid_person_ids" uuid[];--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD CONSTRAINT "storyline_sessions_next_focus_person_id_persons_id_fkey" FOREIGN KEY ("next_focus_person_id") REFERENCES "persons"("id") ON DELETE SET NULL;