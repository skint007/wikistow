ALTER TABLE "plugin_versions" ADD COLUMN "signed_by_login" text;--> statement-breakpoint
ALTER TABLE "plugin_versions" ADD COLUMN "signed_by_name" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "author_login" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "repo" text;