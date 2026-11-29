ALTER TABLE "plugin_versions" ADD COLUMN "signed_by_login" text;--> statement-breakpoint
ALTER TABLE "plugin_versions" ADD COLUMN "signed_by_name" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "author_login" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "repo" text;--> statement-breakpoint
-- Catalog plugins imported before this: their login and repository, from the
-- catalog the server last read, where it still lists them. Their versions'
-- signers stay unknown, since the catalog may have handed a plugin to another
-- author since a version was signed; the app says so.
UPDATE "plugins" AS p SET "author_login" = entry->>'author', "repo" = entry->>'repo'
FROM "plugin_catalog" AS c, jsonb_array_elements(c."catalog"->'plugins') AS entry
WHERE p."from_catalog" AND p."author_login" IS NULL AND entry->>'id' = p."id"
  -- Only where its stored name is that catalog's author's, so one author's
  -- name never goes with another's login and repository.
  AND p."author_name" IS NOT DISTINCT FROM c."catalog"->'authors'->(entry->>'author')->>'name';
