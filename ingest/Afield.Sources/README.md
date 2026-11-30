# Afield.Sources

Connectors live here, **one folder per connector**: `CityEvents/` (`toronto-open-data-events`),
`TplEvents/` (`tpl-events`) and `Ticketmaster/` (`ticketmaster`, registered only when a key exists).
`Common/` holds the shared helpers: CKAN resource lookup, Toronto-to-UTC conversion and a streaming
JSON array reader.

## What a connector is

A class implementing `Afield.Domain.IEventSource`: **fetch + parse + map to `SourceEvent`, and
nothing else.** Validation, geocoding, normalisation, dedup, quality scoring and DB writes are
shared pipeline code in `Afield.Ingest` (EVENT_DATA_MODEL.md §3). Adding a source means adding a
folder here, a `sources` row and an entry in `SourceRegistry.All` (in
`Afield.Ingest/IngestPipeline.cs`). Nothing else changes.

- `Key` matches `sources.key` (kebab-case, e.g. `toronto-open-data-events`).
- Convert times to UTC at the boundary: `Occurrence` rejects any non-zero offset.
- Fill only what the source says. Unknown stays null. Never invent popularity, prices or times.
- Make every request through `SourceContext.Http` (`ISourceHttp`), never `new HttpClient()`, so it
  gets the shared rate limiting, retries, conditional GETs and User-Agent. If the main feed answers
  304, throw `SourceUnchangedException` before yielding anything.
- Use `SourceContext.Clock` for "now" and `SourceContext.Log` for logging.
- Tests use recorded payloads in `Afield.Tests/Sources/Fixtures`, never the network.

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
