-- Fail fast rather than queue behind a long lock (turn_choices and
-- storyline_sessions are hot). Every column is nullable or has a constant
-- default, so none of these rewrites a table.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "joined_at_age" integer;--> statement-breakpoint
ALTER TABLE "person_standings" ADD COLUMN "life_seen_on" date;--> statement-breakpoint
ALTER TABLE "person_standings" ADD COLUMN "life_faded" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "storyline_sessions" ADD COLUMN "life_groups" jsonb;--> statement-breakpoint
ALTER TABLE "turn_choices" ADD COLUMN "hint" text;--> statement-breakpoint
ALTER TABLE "turn_choices" ADD COLUMN "fact" text;