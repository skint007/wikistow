-- Once a new version of a person's contacts record commits, name their
-- account on the "wikistow_contacts" channel: its ID only, never what
-- changed. The server tells that person's own streams, whose apps read the
-- record again (see `listenForTreeChanges`), as when they turn a plugin off
-- on another device. Postgres sends each account once per transaction, and
-- nothing for one that rolls back.
CREATE FUNCTION "wikistow_contacts_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('wikistow_contacts', NEW."account_id"::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "contacts_records_changed" AFTER INSERT ON "contacts_records"
  FOR EACH ROW EXECUTE FUNCTION "wikistow_contacts_changed"();
