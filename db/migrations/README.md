# db/migrations

Plain SQL, applied in order by `Afield.Ingest migrate` (see `ingest/Afield.Ingest/MigrationRunner.cs`).

- **Naming:** `NNNN_name.sql` (four digits, lower-case snake name). Never reuse or reorder a
  number: a file numbered below the latest applied one is refused.
- **Applied files are immutable.** The runner stores a SHA-256 checksum (taken after stripping a
  UTF-8 BOM and normalising CRLF to LF) and refuses to run if an applied file changes. Fix a
  mistake with a new migration.
- **Transactions:** each file runs in its own transaction together with its `schema_migrations`
  row, so it's either fully applied and recorded, or neither.
- **Opt-out:** a file whose first line is exactly `-- afield:no-transaction` runs without an
  explicit transaction (needed for `CREATE INDEX CONCURRENTLY`). Postgres still treats a
  multi-statement file as one implicit transaction, so put **one statement** in such a file.
  It's recorded only after it succeeds; if it fails part-way, clean up by hand.
- **Connection:** run against a **direct** connection, never Neon's `-pooler` host (the runner
  refuses it): the session-level advisory lock that serialises runners doesn't survive PgBouncer.
- **Roles:** migrations create NOLOGIN group roles only. Login users and passwords are created
  out-of-band by the owner.
- Timeouts: `AFIELD_MIGRATE_TIMEOUT_SECONDS` (per statement, default 300) and
  `AFIELD_MIGRATE_LOCK_TIMEOUT_SECONDS` (wait for another runner, default 60).
