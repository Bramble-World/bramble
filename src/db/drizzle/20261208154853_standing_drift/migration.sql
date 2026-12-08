ALTER TYPE "next_pick_reason" ADD VALUE 'drift' BEFORE 'relief';--> statement-breakpoint
ALTER TYPE "standing_source" ADD VALUE 'drift';--> statement-breakpoint
ALTER TABLE "person_standings" ADD COLUMN "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Drift reads from when someone was last seen, so every standing that exists
-- starts from when they were last in a beat the player played: the latest
-- answered beat of any of the player's playthroughs in which they had been met
-- (in a beat at or before that playthrough's playhead), or their latest
-- standing change if that is later. The column's default (now) stays for
-- anyone with neither, so nobody drifts for at least three days from here.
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
      FROM "characters" ch
      JOIN "storyline_sessions" ss
        ON ss."storyline_id" = ch."storyline_id" AND ss."user_id" = s2."user_id"
      JOIN "story_turns" t ON t."session_id" = ss."id" AND t."responded_at" IS NOT NULL
      WHERE ch."person_id" = s2."person_id"
        AND EXISTS (
          SELECT 1
          FROM "event_participants" ep
          JOIN "events" e ON e."id" = ep."event_id"
          WHERE ep."character_id" = ch."id" AND e."narrative_order" <= ss."playhead_order"
        )
    )
  ) AS "at"
  FROM "person_standings" s2
) AS seen
WHERE seen."id" = ps."id" AND seen."at" IS NOT NULL AND seen."at" < ps."last_seen_at";
