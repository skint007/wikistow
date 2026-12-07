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
-- Edits from before (#982), as they were told of until now (each agent's
-- latest edit is in the draft, and in what was published at or after it),
-- from what is stored. An edit is a draft an agent signed that isn't a
-- restore, or one draft retention removed since `agent_edits` recorded it.
-- Publishing or restoring writes no edit.
-- The draft holds each agent's newest edit.
INSERT INTO draft_agent_edits (page_id, agent_id, revision_id, created_at)
WITH edits AS (
  SELECT r.page_id, r.author_identity_id AS agent_id, r.id AS revision_id, r.created_at
  FROM revisions r JOIN agent_profiles a ON a.agent_id = r.author_identity_id
  WHERE r.audience = 'draft' AND r.restored_from IS NULL
  UNION
  SELECT e.page_id, e.agent_id, e.revision_id, e.created_at FROM agent_edits e
  WHERE e.audience = 'draft' AND NOT EXISTS (SELECT 1 FROM revisions r WHERE r.id = e.revision_id)
)
SELECT DISTINCT ON (page_id, agent_id) page_id, agent_id, revision_id, created_at FROM edits
ORDER BY page_id, agent_id, created_at DESC, revision_id DESC;--> statement-breakpoint
-- A version published from a draft holds each agent's newest edit made at
-- or before it; one made from no draft holds none.
INSERT INTO published_agent_edits (publication_id, agent_id, revision_id, created_at)
WITH edits AS (
  SELECT r.page_id, r.author_identity_id AS agent_id, r.id AS revision_id, r.created_at
  FROM revisions r JOIN agent_profiles a ON a.agent_id = r.author_identity_id
  WHERE r.audience = 'draft' AND r.restored_from IS NULL
  UNION
  SELECT e.page_id, e.agent_id, e.revision_id, e.created_at FROM agent_edits e
  WHERE e.audience = 'draft' AND NOT EXISTS (SELECT 1 FROM revisions r WHERE r.id = e.revision_id)
)
SELECT DISTINCT ON (q.id, e.agent_id) q.id, e.agent_id, e.revision_id, e.created_at
FROM revisions q JOIN edits e ON e.page_id = q.page_id AND e.created_at <= q.created_at
WHERE q.audience = 'published' AND q.based_on IS NOT NULL
ORDER BY q.id, e.agent_id, e.created_at DESC, e.revision_id DESC;
