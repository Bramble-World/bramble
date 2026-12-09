-- Fail fast rather than queue behind a long lock on story_templates (the pool's queue).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "story_templates" ADD COLUMN "you_pronouns" text;--> statement-breakpoint
ALTER TABLE "story_templates" ADD COLUMN "audience_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "story_templates" ADD CONSTRAINT "chk_story_templates_you_pronouns" CHECK ("you_pronouns" IN ('he', 'she', 'they'));