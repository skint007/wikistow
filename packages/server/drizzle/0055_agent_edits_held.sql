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
-- Edits recorded before (#982), as they were told of until now: each
-- agent's latest edit of a page is in its draft, unless it published a
-- version with no draft behind it (sent from another page), and in every
-- version of it published at or after the edit.
INSERT INTO draft_agent_edits (page_id, agent_id, revision_id, created_at)
SELECT e.page_id, e.agent_id, e.revision_id, e.created_at
FROM agent_edits e LEFT JOIN revisions r ON r.id = e.revision_id
-- A draft's version may be gone (retention); a published one never is.
WHERE e.audience = 'draft' OR r.based_on IS NOT NULL;--> statement-breakpoint
INSERT INTO published_agent_edits (publication_id, agent_id, revision_id, created_at)
SELECT r.id, e.agent_id, e.revision_id, e.created_at
FROM agent_edits e JOIN revisions r
  ON r.page_id = e.page_id AND r.audience = 'published' AND r.created_at >= e.created_at;
