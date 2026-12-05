ALTER TABLE "users" ADD COLUMN "language" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "language_chosen_at" timestamp with time zone;