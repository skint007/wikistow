CREATE TABLE "plugin_catalog" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"url" text NOT NULL,
	"catalog" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" text,
	"lease_until" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_catalog_one" CHECK ("plugin_catalog"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "plugin_catalog_skips" (
	"plugin_id" text NOT NULL,
	"hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_catalog_skips_unique" UNIQUE NULLS NOT DISTINCT("plugin_id","hash")
);
--> statement-breakpoint
ALTER TABLE "plugins" ALTER COLUMN "owner_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "from_catalog" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "author_name" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD CONSTRAINT "plugins_owner" CHECK (case when "plugins"."from_catalog" then "plugins"."owner_id" is null and "plugins"."visibility" = 'shared' else "plugins"."owner_id" is not null end);