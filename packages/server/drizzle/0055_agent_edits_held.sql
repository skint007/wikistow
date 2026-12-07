CREATE TABLE "draft_agent_edits" (
	"page_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "draft_agent_edits_page_id_agent_id_pk" PRIMARY KEY("page_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "published_agent_edits" (
	"publication_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "published_agent_edits_publication_id_agent_id_pk" PRIMARY KEY("publication_id","agent_id")
);
--> statement-breakpoint
ALTER TABLE "draft_agent_edits" ADD CONSTRAINT "draft_agent_edits_page_id_nodes_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_agent_edits" ADD CONSTRAINT "draft_agent_edits_agent_id_agent_profiles_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent_profiles"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "published_agent_edits" ADD CONSTRAINT "published_agent_edits_publication_id_revisions_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "published_agent_edits" ADD CONSTRAINT "published_agent_edits_agent_id_agent_profiles_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent_profiles"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Pages written before (#982): the same rules as `holdAgentEdits`, replayed
-- over each page's stored versions in the order they were written: drafts by
-- their number (`draft_seq`), and a publication right after the draft it was
-- made from, before the next. A restore and the draft a publication was made
-- from are kept for this; an agent's draft that retention removed is
-- replayed from `agent_edits`, which keeps its latest, after the stored
-- drafts saved before it. Only pages an agent drafted can hold an edit.
DO $$
DECLARE
  p record;
  v record;
BEGIN
  FOR p IN
    SELECT DISTINCT r.page_id FROM revisions r
    JOIN agent_profiles a ON a.agent_id = r.author_identity_id
    WHERE r.audience = 'draft'
    UNION SELECT page_id FROM agent_edits WHERE audience = 'draft'
  LOOP
    FOR v IN
      SELECT * FROM (
        SELECT r.id, r.audience, r.based_on, r.restored_from, r.created_at, a.agent_id,
          CASE WHEN r.audience = 'draft' THEN r.draft_seq::numeric
            ELSE coalesce(d.draft_seq, 0) + 0.5 END AS place,
          coalesce(r.published_seq, 0) AS seq
        FROM revisions r
        LEFT JOIN agent_profiles a ON a.agent_id = r.author_identity_id
        LEFT JOIN revisions d ON r.audience = 'published' AND d.id = r.based_on
        WHERE r.page_id = p.page_id
        UNION ALL
        SELECT e.revision_id, 'draft', NULL, NULL, e.created_at, e.agent_id,
          coalesce((SELECT max(r.draft_seq) FROM revisions r
            WHERE r.page_id = p.page_id AND r.audience = 'draft'
              AND r.created_at <= e.created_at), 0) + 0.75,
          0
        FROM agent_edits e
        WHERE e.page_id = p.page_id AND e.audience = 'draft'
          AND NOT EXISTS (SELECT 1 FROM revisions r WHERE r.id = e.revision_id)
      ) versions
      ORDER BY place, seq, id
    LOOP
      IF v.audience = 'draft' AND v.restored_from IS NOT NULL THEN
        DELETE FROM draft_agent_edits WHERE page_id = p.page_id;
        INSERT INTO draft_agent_edits (page_id, agent_id, revision_id, created_at)
        SELECT p.page_id, agent_id, revision_id, created_at
        FROM published_agent_edits WHERE publication_id = v.restored_from;
      ELSIF v.audience = 'draft' AND v.agent_id IS NOT NULL THEN
        INSERT INTO draft_agent_edits (page_id, agent_id, revision_id, created_at)
        VALUES (p.page_id, v.agent_id, v.id, v.created_at)
        ON CONFLICT (page_id, agent_id) DO UPDATE SET revision_id = excluded.revision_id,
          created_at = excluded.created_at;
      ELSIF v.audience = 'published' AND v.based_on IS NOT NULL THEN
        INSERT INTO published_agent_edits (publication_id, agent_id, revision_id, created_at)
        SELECT v.id, agent_id, revision_id, created_at
        FROM draft_agent_edits WHERE page_id = p.page_id;
      END IF;
    END LOOP;
  END LOOP;
END $$;
