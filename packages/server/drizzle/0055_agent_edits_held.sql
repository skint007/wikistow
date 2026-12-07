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
-- Edits recorded before (#982), as they were told of until now, from each
-- agent's latest version of each page (`agent_edits`). A publication's own
-- draft is never removed, nor its signed author, so where that version is
-- an agent's publication of its own draft, the edit is that draft; where it
-- published someone else's draft, it wrote nothing in the draft.
-- The draft holds an edit made in it.
INSERT INTO draft_agent_edits (page_id, agent_id, revision_id, created_at)
WITH backfilled AS (
  SELECT e.page_id, e.agent_id, coalesce(d.id, e.revision_id) AS revision_id,
    coalesce(d.created_at, e.created_at) AS created_at,
    e.audience = 'draft' OR d.id IS NOT NULL AS drafted
  FROM agent_edits e
  LEFT JOIN revisions p ON e.audience = 'published' AND p.id = e.revision_id
  LEFT JOIN revisions d ON d.id = p.based_on AND d.author_identity_id = e.agent_id
)
SELECT page_id, agent_id, revision_id, created_at FROM backfilled WHERE drafted;--> statement-breakpoint
-- A publication holds the agent's draft it was made from, exactly.
INSERT INTO published_agent_edits (publication_id, agent_id, revision_id, created_at)
SELECT q.id, a.agent_id, d.id, d.created_at
FROM revisions q
JOIN revisions d ON d.id = q.based_on
JOIN agent_profiles a ON a.agent_id = d.author_identity_id
WHERE q.audience = 'published';--> statement-breakpoint
-- And, where that doesn't say, each edit published at or after it.
INSERT INTO published_agent_edits (publication_id, agent_id, revision_id, created_at)
WITH backfilled AS (
  SELECT e.page_id, e.agent_id, coalesce(d.id, e.revision_id) AS revision_id,
    coalesce(d.created_at, e.created_at) AS created_at,
    e.audience = 'draft' OR d.id IS NOT NULL AS drafted
  FROM agent_edits e
  LEFT JOIN revisions p ON e.audience = 'published' AND p.id = e.revision_id
  LEFT JOIN revisions d ON d.id = p.based_on AND d.author_identity_id = e.agent_id
)
SELECT q.id, e.agent_id, e.revision_id, e.created_at
FROM backfilled e JOIN revisions q
  ON q.page_id = e.page_id AND q.audience = 'published' AND q.created_at >= e.created_at
ON CONFLICT DO NOTHING;
