-- Fail fast rather than queue behind a long lock on story_templates (the pool's queue).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "story_template_reason" ADD VALUE 'adult_life';