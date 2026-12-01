# Neon setup (owner only)

Claude never writes to Neon. These are the steps the owner runs, in order. Each one is safe to
repeat.

## 1. Apply the schema (after each merge that adds a migration)

GitHub → Actions → **db-migrate** → Run workflow:
1. `mode = dry-run` and read the pending list.
2. `mode = apply`, `confirm = migrate-neon`.

The workflow uses the `NEON_DIRECT_URL` secret (the owner role, direct host, not `-pooler`).

## 2. Create the two login roles (once, after 0003 is applied)

Neon console → project `afield` → **SQL Editor**, database `afield`, role `afield_owner`.
Generate two strong passwords in your password manager. Don't paste them anywhere else.

```sql
-- Ingestion: read/write on tables through the afield_write group.
CREATE ROLE afield_ingest LOGIN PASSWORD '<password 1>' IN ROLE afield_write;

-- Web tier (M3): SELECT on the read-model views only, through afield_read.
CREATE ROLE afield_web LOGIN PASSWORD '<password 2>' IN ROLE afield_read;
```

Check that they're least-privilege (both should be `false`):

```sql
SELECT rolname,
       pg_has_role(rolname, 'neon_superuser', 'member') AS is_neon_superuser,
       rolcreaterole
FROM pg_roles WHERE rolname IN ('afield_ingest', 'afield_web');
```

Roles made from the Neon console or CLI join `neon_superuser`, which is why these are made with
SQL instead.

**Done on 2026-11-30 (M3):** `afield_web` was created this way, with `ALTER ROLE afield_web SET
statement_timeout = '5s'` (applies on direct connections only; Neon's pooler ignores it, so the web
also sets a client-side `query_timeout`). Its **pooled** URL is the Vercel env var
`AFIELD_WEB_DB_URL` (Production, sensitive) and the untracked `web/.env.neon.local`. Prove what it can
and can't do with `node web/scripts/check-web-login.mjs` (PASS/FAIL lines, never prints the URL).
To rotate: `ALTER ROLE afield_web PASSWORD '<new>'`, then update both places and redeploy.

## 3. Store the ingestion connection string

Build the URI from the **direct** host shown in Neon → Connect, not the `-pooler` one:

```
postgresql://afield_ingest:<password 1>@<direct-host>/afield?sslmode=require
```

```powershell
gh secret set NEON_INGEST_URL --repo UmaisNisar/afield   # paste the URI at the prompt
```

Then switch the scheduled job on. It is skipped, costing 0 Actions minutes, until this repo
variable is `true`:

```powershell
gh variable set INGEST_ENABLED --body true --repo UmaisNisar/afield
```

To pause ingestion later, set it to `false`.

## 4. Ticketmaster (whenever the key arrives)

```powershell
gh secret set TICKETMASTER_API_KEY --repo UmaisNisar/afield    # paste the key at the prompt
dotnet user-secrets set TICKETMASTER_API_KEY "<key>" --project ingest/Afield.Ingest   # local runs only
```

The pipeline registers the Ticketmaster connector only when the key is set.

## 5. First run and checks

GitHub → Actions → **ingest** → Run workflow (`force = true` the first time). Then, in the SQL
Editor:

```sql
-- Latest run per source
SELECT DISTINCT ON (s.key) s.key, r.started_at, r.status, r.fetched, r.created, r.updated,
       r.unchanged, r.rejected, r.error_summary
FROM source_runs r JOIN sources s ON s.id = r.source_id
ORDER BY s.key, r.started_at DESC;

-- M2 exit criterion: at least 150 events in the next 7 days
SELECT count(DISTINCT event_id) FROM v_feed_candidates WHERE starts_at < now() + interval '7 days';
```

## 6. M5 travel data (after M5 is merged)

1. Apply `0006_travel` with **db-migrate** as in step 1 (dry-run, then apply). It adds columns to
   `parking_facilities` and `transit_stations`, a `reference_loads` table and two columns at the end
   of `v_event_detail`. Check that the ingest group can write the new table (expect `true`):

   ```sql
   SELECT has_table_privilege('afield_write', 'reference_loads', 'INSERT');
   ```

2. The first load needs nothing else: the next scheduled **ingest** run loads Green P parking and
   the TTC subway/LRT/streetcar stops after the event sources, because neither has been loaded yet.
   After that, each is checked at most once a day and reloaded only when its file changed. The
   transit load downloads the 68 MB TTC GTFS zip and adds about a minute to that run.
   To load now instead: Actions → **ingest** → Run workflow with `force = true`.
3. Check it in the SQL Editor:

   ```sql
   SELECT key, version, row_count, loaded_at, checked_at FROM reference_loads ORDER BY key;
   -- 2026-11-30 locally: parking 146 rows (2026 Q3); transit-ttc 747 rows (S1000544 until 2026-12-19)
   SELECT mode, count(*) FROM transit_stations WHERE agency = 'ttc' GROUP BY mode;
   -- about 70 subway, 39 lrt, 638 streetcar
   ```

A failed reference load keeps the previous rows and never fails the job. The **Ingest** step's
output shows one `reference parking …` and one `reference transit-ttc …` line (`loaded`,
`unchanged`, `not due`, `skipped: run time budget spent` or `FAILED: <reason>`). The **Health**
step prints a `WARN  reference …` line, without failing, when a reference has never loaded, when
the TTC feed's end date has passed, or when the parking quarter is more than two quarters old.

## Kill switches

```sql
UPDATE sources SET enabled = false WHERE key = '<source key>';   -- stop a source, no deploy needed
```
