-- Fail fast rather than queue behind a long lock. Both columns are nullable,
-- so neither rewrites the table.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "life_kind" text;--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "born_at_age" integer;
