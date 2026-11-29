ALTER TABLE "plugin_versions" ADD COLUMN "signed_by_login" text;--> statement-breakpoint
ALTER TABLE "plugin_versions" ADD COLUMN "signed_by_name" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "author_login" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "repo" text;--> statement-breakpoint
-- Catalog plugins imported before this: their login and repository, and each
-- listed version's signer, from the catalog the server last read, where it
-- still lists them. Others stay unknown, and the app says so.
UPDATE "plugins" AS p SET "author_login" = entry->>'author', "repo" = entry->>'repo'
FROM "plugin_catalog" AS c, jsonb_array_elements(c."catalog"->'plugins') AS entry
WHERE p."from_catalog" AND p."author_login" IS NULL AND entry->>'id' = p."id";
--> statement-breakpoint
UPDATE "plugin_versions" AS v
SET "signed_by_login" = entry->>'author',
  "signed_by_name" = coalesce(c."catalog"->'authors'->(entry->>'author')->>'name', entry->>'author')
FROM "plugin_catalog" AS c, jsonb_array_elements(c."catalog"->'plugins') AS entry,
  jsonb_array_elements(entry->'versions') AS version
WHERE v."signed_by_login" IS NULL AND entry->>'id' = v."plugin_id" AND version->>'hash' = v."hash";
