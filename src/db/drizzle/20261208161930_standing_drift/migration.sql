ALTER TYPE "next_pick_reason" ADD VALUE 'drift' BEFORE 'relief';--> statement-breakpoint
ALTER TYPE "standing_source" ADD VALUE 'drift';--> statement-breakpoint
ALTER TABLE "person_standings" ADD COLUMN "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "person_standings" ADD COLUMN "chosen_closeness" smallint;--> statement-breakpoint
ALTER TABLE "person_standings" ADD CONSTRAINT "chk_person_standings_chosen_closeness" CHECK ("chosen_closeness" BETWEEN 0 AND 100);--> statement-breakpoint
-- Drift reads from when someone was last seen, so every standing that exists
-- starts from the latest beat the player answered that they were in, by the
-- same rule the consequence step now follows as far as the history allows: a
-- beat where they sent a text or a DM (`turn_surfaces`), or whose consequences
-- wrote an event with them in it (`events.triggered_by_turn_id`), or their
-- latest standing change, whichever is latest. Which scripted event a past
-- beat was written on isn't recorded, so those can't count. The column's
-- default (now) stays for anyone with none of these, so nobody drifts for at
-- least three days from here.
UPDATE "person_standings" AS ps
SET "last_seen_at" = seen."at"
FROM (
  SELECT s2."id", GREATEST(
    (
      SELECT max(c."created_at")
      FROM "person_standing_changes" c
      WHERE c."person_id" = s2."person_id"
    ),
    (
      SELECT max(t."responded_at")
      FROM "storyline_sessions" ss
      JOIN "story_turns" t ON t."session_id" = ss."id" AND t."responded_at" IS NOT NULL
      JOIN "turn_surfaces" ts ON ts."turn_id" = t."id"
      WHERE ss."user_id" = s2."user_id"
        AND (
          (ts."type" = 'imessage_notifications'
            AND ts."payload"->'notifications' @> jsonb_build_array(
              jsonb_build_object('personId', s2."person_id"::text)))
          OR (ts."type" = 'dm_messages' AND ts."payload"->>'personId' = s2."person_id"::text)
        )
    ),
    (
      SELECT max(t."responded_at")
      FROM "characters" ch
      JOIN "event_participants" ep ON ep."character_id" = ch."id"
      JOIN "events" e ON e."id" = ep."event_id" AND e."triggered_by_turn_id" IS NOT NULL
      JOIN "story_turns" t ON t."id" = e."triggered_by_turn_id" AND t."responded_at" IS NOT NULL
      WHERE ch."person_id" = s2."person_id"
    )
  ) AS "at"
  FROM "person_standings" s2
) AS seen
WHERE seen."id" = ps."id" AND seen."at" IS NOT NULL AND seen."at" < ps."last_seen_at";
