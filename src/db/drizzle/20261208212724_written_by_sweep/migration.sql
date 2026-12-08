ALTER TABLE "story_turns" ADD COLUMN "written_by_sweep" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Cheap backfill: replies the sweep announced. Others written before this stay unmarked.
UPDATE "story_turns" SET "written_by_sweep" = true WHERE "id" IN (SELECT "anchor_turn_id" FROM "push_sends" WHERE "kind" = 'reply_arrived');