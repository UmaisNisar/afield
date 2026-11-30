# Afield.Sources

Connectors live here, **one folder per connector** (`Ticketmaster/`, `TorontoOpenData/`, ...).
No connectors exist yet; the first ones arrive in M2.

## What a connector is

A class implementing `Afield.Domain.IEventSource`: **fetch + parse + map to `SourceEvent`, and
nothing else.** Validation, geocoding, normalisation, dedup, quality scoring and DB writes are
shared pipeline code in `Afield.Ingest` (EVENT_DATA_MODEL.md §3). Adding a source means adding a
folder here, a `sources` row and an entry in `SourceRegistry.All` (in
`Afield.Ingest/IngestPipeline.cs`). Nothing else changes.

- `Key` matches `sources.key` (kebab-case, e.g. `toronto-open-data-events`).
- Convert times to UTC at the boundary: `Occurrence` rejects any non-zero offset.
- Fill only what the source says. Unknown stays null. Never invent popularity, prices or times.
- Get HTTP clients from `SourceContext.CreateHttpClient`, never `new HttpClient()`, so every
  request gets the shared rate limiting, retries, conditional GETs and User-Agent.
- Use `SourceContext.Clock` for "now" and `SourceContext.Log` for logging.
- Tests use recorded payloads in `Afield.Tests`, never the network.

## Allowlist and robots rules (CLAUDE.md hard rule 2)

- Only APIs, open data, or allowlisted pages whose **robots.txt and terms permit extraction**.
  Robots.txt and terms are re-checked on every run, not once.
- **Never get around a 403, 429 or challenge page.** Stop, log it, and let the run be marked
  failed or partial. No header spoofing, proxy rotation or headless-browser workarounds.
- **Media sites are off-limits:** blogTO, NOW, Toronto.com.
- Record what we may show in `sources.licence_note`, the required credit in
  `sources.attribution`, and whether images may be displayed in `sources.images_allowed`
  (hard rule 3: images need rights).
- Facts and evidence for each source live in `docs/DATA_SOURCE_RESEARCH.md`. A new source is
  researched there first.
