-- Group roles only: NOLOGIN, no passwords. Login users are created out-of-band by the owner and
-- granted one of these (e.g. GRANT afield_write TO <ingest login>).
--   afield_read   schema USAGE only. M2 grants it SELECT on the read-model views, never on tables.
--   afield_write  ingestion: SELECT/INSERT/UPDATE/DELETE on tables and sequence use.
-- Roles are cluster-wide, so creation tolerates a role that already exists (or is being created
-- concurrently by a migration in another database). ALTER ... NOLOGIN then makes sure a
-- pre-existing role can't keep LOGIN.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'afield_read') THEN
        CREATE ROLE afield_read NOLOGIN;
    END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
ALTER ROLE afield_read NOLOGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'afield_write') THEN
        CREATE ROLE afield_write NOLOGIN;
    END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
ALTER ROLE afield_write NOLOGIN;

-- Writers also get the read model (views) through afield_read.
GRANT afield_read TO afield_write;

GRANT USAGE ON SCHEMA public TO afield_read;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO afield_write;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO afield_write;

-- Default privileges apply to objects created later by the role running migrations.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO afield_write;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO afield_write;

-- Migration bookkeeping and PostGIS's reference table are owner-only for writes.
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM afield_write;
REVOKE INSERT, UPDATE, DELETE ON spatial_ref_sys FROM afield_write;
