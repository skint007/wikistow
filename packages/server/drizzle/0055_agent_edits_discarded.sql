ALTER TABLE "agent_edits" ADD COLUMN "discarded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Agents' drafts a restore put a published version in place of before this was recorded (#982),
-- as far as draft retention kept the restores. An agent's own restore is its edit, not after it.
UPDATE "agent_edits" e SET "discarded" = true
WHERE e."audience" = 'draft'
  AND EXISTS (
    SELECT 1 FROM "revisions" r
    WHERE r."page_id" = e."page_id" AND r."audience" = 'draft'
      AND r."restored_from" IS NOT NULL AND r."created_at" > e."created_at")
  AND NOT EXISTS (
    SELECT 1 FROM "page_heads" h JOIN "revisions" p ON p."id" = h."published_head"
    WHERE h."page_id" = e."page_id" AND p."created_at" >= e."created_at");
