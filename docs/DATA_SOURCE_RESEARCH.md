# Data source research: Toronto events

Research date: 2026-11-29. Constraint: $0 MVP, and only sources that are legally usable (APIs, official
feeds, open data, or pages whose terms and robots.txt allow extraction). No access restrictions bypassed.

**Method.** Developer docs, terms and dataset pages were fetched live and are cited by URL. Keyless
endpoints were called with `curl` and the responses parsed locally. No API keys were obtained or used, so
**any source that needs a key is documented only up to "needs a key"**. Anything not confirmed from a
fetched page or a real response is marked **UNVERIFIED**.

**Budget note.** This used about 22 WebFetch/WebSearch calls plus about 85 scripted HTTP requests (most of
them robots.txt files and venue listing pages, fetched in batches). That is past the 60-fetch target, so
research stopped there. The gaps are listed in §7.

---

## 1. Claims checked

| Claim | Verdict | Evidence |
|---|---|---|
| Eventbrite removed public event search around 2019–2020 | **Confirmed.** | An Eventbrite post in the official API group (5 Dec 2019) says `GET /v3/events/search/` "will be shut down at 11:59 pm PT on Thursday, December 12, 2019", because "Allowing public access to this particular API was impacting our platform." The alternatives it offers are lookups by event ID, `/v3/venues/:id/events/` and `/v3/organizations/:id/events/`, or the distribution partner program. https://groups.google.com/g/eventbrite-api/c/FT2MsDswdrA. A full cutoff on 20 Feb 2020 is reported only by secondary sources (UNVERIFIED). |
| Meetup's API now needs Meetup Pro | **Confirmed.** | The API page says "Get API access and more with Meetup Pro … pro gives you API access" (https://www.meetup.com/api/general/). The Pro price is UNVERIFIED. |
| Ticketmaster Discovery: free key, about 5,000 calls/day | **5,000/day confirmed. "Free" not stated.** | Getting started: "default quota of 5000 API calls per day" and "rate limitation of 5 requests per second" (https://developer.ticketmaster.com/products-and-docs/apis/getting-started/). The FAQ instead says "2 requests per second and 5000 requests per day" (https://developer.ticketmaster.com/support/faq/). Neither page states a price, though no paid tier is shown for the public API. Treat the limit as 2 rps to be safe. |
| City of Toronto Open Data has a "Festivals & Events" dataset | **Confirmed. Live and maintained.** | CKAN `package_show?id=festivals-events`: owner Economic Development & Culture, refresh_rate "Real-time", last_refreshed **2026-11-29 21:53**, licence open-government-licence-toronto, JSON resource. The newest record `__ModifiedOn` is 2026-11-27. Details in §2.1. |

---

## 2. Measured responses (keyless sources)

### 2.1 City of Toronto: Festivals & Events (dataset `festivals-events`)

- Endpoint: `https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/9201059e-43ed-4369-885e-0b867652feac/resource/8900fdb2-7f6c-4f50-8581-b463311ff05d/download/file.json`
  (found through CKAN `package_show`; resolve it at runtime rather than hard-coding it).
- Shape: `{"value":[ ... ]}` with **one row per occurrence**. 29,473 rows and **247 MB** in one file.
  It includes past occurrences back to 2025-02-23 (26,943 rows are in the past). Group rows by `submission_id` to get events.
- Sub-calendars (`calendar_name`) include Tourism (the main one), HAC Exhibits & Events (City museums),
  Public Markets, St. Lawrence Market Events, Cultural Hotspots, Parks & Recreation, Skate Lending Library,
  Ravine Days, PFR Forestry Tours, Biidaasige Park and Doors Open. **Toronto Parks events come through this feed.**

| Window (from 2026-11-29) | Occurrences | Distinct events (`submission_id`) |
|---|---|---|
| Next 7 days | 418 | **161** |
| Next 30 days | 1,642 | **308** |
| All future (to 2027-12) | 2,530 | 407 |

Field coverage over the 308 distinct events in the next 30 days:

| Field | Coverage | Notes |
|---|---|---|
| lat/lng | 98% (303/308) | In `event_locations[].location_gps`, a JSON string such as `[{"gps_lat":43.75,"gps_lng":-79.25}]`. `geo_lat`/`geo_long` are present but **empty**. |
| Image | 84% (259/308) | `event_image[]` gives `bin_id`, `file_name` and `alt`, but **no URL**. The URL pattern is UNVERIFIED. |
| Free flag | 100% | `free_event` Yes/No: 172 Yes, 136 No (counted over distinct events). |
| Price | 42% (130/308) | `event_price*` fields (low/high/adult/child/pwyc/...). |
| Categories | 100% | 31 values: Arts/Exhibits, Family/Children, Cultural, Celebrations, Food/Culinary, Live Performances, Museum, Theatre, Artisan, Farmers' Market, Music, Comedy, Nightlife, Seminars/Workshops, and more. |
| Description | 100% short, most have long | `short_description` and `event_description`. |
| URLs | 98% `event_website`, 52% `ticket_website` | |
| Accessibility | 100% | `accessible_event` and `event_features` (washrooms, parking). |

Institution coverage, counted by name match over the 407 future events: St. Lawrence Market 31, ROM 7,
Canadian Stage 5, Harbourfront 4, Massey Hall/RTH 3, Evergreen 3, TIFF 2, Kensington 2, AGO 1, Aga Khan 1,
TBG 1, Distillery 1, Gardiner 0, Soulpepper 0, Casa Loma 0. The City calendar reaches some venues that
block scripted access (AGO, TIFF), but only thinly.

### 2.2 Toronto Public Library: Library Branch Programs and Events Feed (dataset `library-branch-programs-and-events-feed`)

- Owner: Toronto Public Library. Refresh "As available"; last_refreshed **2026-11-26**. CSV, XML and JSON
  (JSON is 4.1 MB). It is also in the CKAN datastore (`datastore_active: true`), so it can be queried through `datastore_search`.
- Shape: a flat array with one row per occurrence. 6,293 rows dated 2026-07-31 to 2028-12-16. Fields:
  `EventID, Title, StartTime, EndTime, StartDateLocal, LocationName, Audiences, Languages, EventTypes,
  IsRecurring, IsFull, RegistrationClosed, Status, RegistrationIsFull, FeaturedImageUrl, LastUpdatedOn`.

| Window | Occurrences | Distinct titles |
|---|---|---|
| Next 7 days | 814 | 507 |
| Next 30 days | 2,851 | 1,223 |

| Field | Coverage |
|---|---|
| lat/lng | **None.** 109 branch names. Coordinates need a join to dataset `library-branch-general-information` (GeoJSON, EPSG:4326). Whether the branch names match exactly is UNVERIFIED. |
| Image | 100%, but only 78 distinct URLs (generic category icons on `tpl.bibliocommons.com`). |
| Price | None. Library programs are usually free (UNVERIFIED per row). **Checked 2026-11-30 (M3):** the feed has no price, fee or cost field; tpl.ca describes many program families as free (kids & families, Digital Innovation Hubs, exhibits) but publishes no "all programs are free" statement. Decision: TPL prices stay `unknown` ("Price not listed"), never shown as Free. |
| Description | **None.** Title only. |
| Categories | `EventTypes`: Crafts & Hobbies, Arts & Entertainment, Culture, Storytimes, Science & Engineering, Coding & Robotics, Book Clubs, Author Talks & Lectures, Exhibits, and more. `Audiences` skews to children (about 48% of rows are preschool or school-age). |
| Deep link | `https://tpl.bibliocommons.com/events/{EventID}` returned HTTP 200 when tested. |

### 2.3 Keyless probes of keyed APIs (real responses)

| Endpoint | HTTP | Body |
|---|---|---|
| `api.seatgeek.com/2/events?venue.city=Toronto` | 403 | `Client is required - visit "https://seatgeek.com/account/develop"` |
| `api.songkick.com/api/3.0/search/locations.json` | 401 | `Invalid or missing apikey` |
| `rest.bandsintown.com/artists/drake/events?app_id=test` | 403 | `explicit deny in an identity-based policy` |
| `api.lu.ma/public/v1/calendar/list-events` | 400 | `Please provide an API key.` |
| `api.predicthq.com/v1/events/` | 401 | `unauthorized` |

### 2.4 Wikidata SPARQL (festivals located in Toronto, Q172)

Query: items that are instances of festival (Q132241, including subclasses) with P276 or P131 = Toronto.
Result: **66 distinct items**. Coverage: official website 42, inception 38, image 14, coordinates 8.
Film festivals dominate. Also present: Caribana, Luminato, Toronto Fringe, Hot Docs, NXNE, Beaches Jazz,
CONTACT, Cavalcade of Lights and Fan Expo. Some items are single editions (for example "2016 Toronto
International Film Festival"). **No upcoming dates.** Day-in-year properties were not queried.

---

## 3. Summary table

Viable means viable for the $0 MVP. Complexity is S, M or L.

| # | Source | Type | Access | Auth | Cost | Complexity | Viable | Key terms clause (URL) |
|---|---|---|---|---|---|---|---|---|
| 1 | City of Toronto Festivals & Events | Civic open data | CKAN JSON download | None | $0 | M (247 MB file, occurrence model) | **Yes** | OGL-Toronto: "worldwide, royalty-free, perpetual, non-exclusive licence … including for commercial purposes". It excludes "Third party rights the Information Provider is not authorized to licence" (https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/) |
| 2 | TPL Programs & Events feed | Civic open data | CKAN JSON/CSV or datastore API | None | $0 | S (plus a branch geo join) | **Yes** | Dataset licence `open-government-licence-toronto` (CKAN metadata). The TPL policy page was not fetched (404). |
| 3 | Ticketmaster Discovery v2 | Ticketing API | REST | API key (registration) | $0 (no price stated) | S | **Yes (needs key)** | "Cache or store any Event Content other than for reasonable periods" is prohibited. You must "Remove … within 24 hours any Event Content … the owner asks you to remove" (https://developer.ticketmaster.com/support/terms-of-use/) |
| 4 | The Events Calendar REST API on venue sites (Gardiner, TBG) | Venue CMS JSON | `/wp-json/tribe/events/v1/events` | None | $0 | S per site | **Conditional** | Robots differ by site (§5). The sites' terms were not checked (UNVERIFIED). |
| 5 | schema.org JSON-LD on venue pages (ROM, Gardiner, TBG) | Page markup | HTML fetch and parse | None | $0 | M | **Conditional** | ROM: "All other uses are prohibited without the express written authorization of ROM" (https://www.rom.on.ca/terms-of-use) |
| 6 | Wikidata | Open knowledge graph | SPARQL | None | $0 | S | **Yes (anchors only)** | Structured data "released into the public domain under Creative Commons Zero" (https://www.wikidata.org/wiki/Wikidata:Licensing) |
| 7 | Eventbrite | Ticketing API | REST by venue, organization or event ID | Token (type UNVERIFIED) | $0 (UNVERIFIED) | M (organizer list to curate) | **Conditional** | Search shut down 2019-12-12 (§1). The API terms were not fetched (UNVERIFIED). |
| 8 | SeatGeek | Ticketing API | REST | `client_id` | UNVERIFIED | S | **Conditional / UNVERIFIED** | The developer portal is JS-only and the `seatgeek.com/api-terms` page returned 403 to fetch, so the terms are unread. |
| 9 | City "Registered Programs and Drop In Courses Offering" | Civic open data | CKAN | None | $0 | M | **Candidate, not inspected** | OGL-Toronto. Refreshed weekly (last 2026-11-26). Contents UNVERIFIED. |
| 10 | City "Cultural Hotspot – Points of Interest" | Civic open data | CKAN GeoJSON | None | $0 | S | Places, not events | Refreshed annually (last 2026-10-19). |
| 11 | Meetup | Community API | GraphQL | OAuth + **Meetup Pro** | Paid | M | **No** | "Get API access and more with Meetup Pro" (https://www.meetup.com/api/general/) |
| 12 | Songkick | Concerts API | REST | Key | **License fee** | S | **No** | "subject to … a license fee". "not approving API requests for student projects, educational purposes or hobbyist purposes" (https://www.songkick.com/developer) |
| 13 | Bandsintown | Concerts API | REST per artist | `app_id` | n/a | S | **No** | "only allows artists and anyone working on their behalf" (https://help.artists.bandsintown.com/en/articles/3372745-can-i-have-access-to-the-api-and-an-api-key-if-i-m-not-an-artist). No search by location is documented. |
| 14 | Luma | Event platform API | REST | Key, **Luma Plus** | Paid | S | **No** | "you need a Luma Plus subscription"; "API keys are scoped to a single calendar" (https://docs.luma.com/reference/getting-started-with-your-api) |
| 15 | AllEvents | Aggregator API | REST | Trial on request | "Get in touch … about the pricing" | S | **No** | https://allevents.in/pages/events-api |
| 16 | PredictHQ | Event intelligence API | REST | Key | Free trial only | S | **No** | "Free Trial - No Credit Card Needed"; no free tier is listed (https://www.predicthq.com/pricing) |
| 17 | Universe | Ticketing GraphQL | GraphQL | UNVERIFIED | UNVERIFIED | M | **Unknown** | https://developers.universe.com/ lists a GraphQL API. The scope page returned 404. |
| 18 | blogTO | Media | n/a | n/a | n/a | n/a | **No** | Prohibits using "manual or automated software … to 'crawl' or 'spider' any page". Content is "only for your own personal, non-commercial use" (https://www.blogto.com/termsofservice/) |
| 19 | Toronto.com (Torstar) | Media | n/a | n/a | n/a | n/a | **No** | Prohibits "using robots, spiders, scripts … to data mine or scrape … without the prior written consent" (https://www.torstar.ca/terms) |
| 20 | NOW Toronto | Media (TEC plugin, 231 JSON-LD events on its listing) | n/a | n/a | n/a | n/a | **No** | robots.txt `Disallow: /wp-json/`. The T&C page is only a privacy policy and grants no reuse licence (https://nowtoronto.com/terms-and-conditions/). |
| 21 | Destination Toronto | Tourism board | n/a | n/a | n/a | n/a | **No (until permission)** | robots.txt allows `*` but blocks GPTBot, ClaudeBot and Google-Extended. The terms URL tried returned 404 (UNVERIFIED). There is no JSON-LD on the listing. |

Reliability and update frequency:

| Source | Reliability | Update frequency | Attribution |
|---|---|---|---|
| City Festivals & Events | High (official, organizer-submitted, City-approved) | Labelled "Real-time"; the portal refreshed it on research day | "Contains information licensed under the Open Government Licence – Toronto." |
| TPL feed | High (from the bibliocommons system) | "As available"; observed 3 days old | Same OGL-Toronto statement (the dataset licence field). The TPL-specific wording found in a search snippet ("…Open Government Licence – Toronto Public Library") is UNVERIFIED. |
| Ticketmaster | High for ticketed events | Live | No attribution clause on the general terms page. The Partner Terms and branding guide were not read (UNVERIFIED). |
| TEC REST / JSON-LD venues | Medium (breaks when a site is redesigned) | Live | Link back to the venue page. Use facts only unless the terms say otherwise. |
| Wikidata | Medium (incomplete, stale editions) | Community-edited | CC0, no attribution required. Credit it anyway. |

---

## 4. Recommended MVP source set (priority order)

| Priority | Source | Why | Expected weekly volume (measured) |
|---|---|---|---|
| 1 | **City of Toronto Festivals & Events** | Keyless and licensed for commercial use. Best coverage of festivals, markets, exhibitions, Parks, City museums and free events. Has lat/lng, categories and a free flag. | **About 160 distinct events** active in the next 7 days (418 occurrences). About 310 in the next 30 days. |
| 2 | **TPL Programs & Events feed** | Keyless and licensed. Covers workshops, talks, author events and exhibits. All free (UNVERIFIED per row). | 507 distinct titles in 7 days. After filtering to adult, teen and all-ages and the interesting EventTypes, expect far fewer (not measured). |
| 3 | **Ticketmaster Discovery** | The only verified, self-serve route to concerts, sports and major theatre (Scotiabank Arena, Budweiser Stage, Massey Hall and others). | **UNVERIFIED.** Not called because it needs a key. Measure on the first run with geoPoint + radius. |
| 4 | **Venue connector (TEC REST, then JSON-LD), allowlist only** | Fills gaps for niche venues. Today only TBG is clean on robots (§5). | Small: TBG returned 9 upcoming events in total and Gardiner 40 occurrences in total. |
| 5 | **Wikidata festival anchors** | CC0 seed list for "this month" anchors (TIFF, Caribana, Luminato, Fringe, Hot Docs). Dates are maintained by hand. | Seasonal. 66 items to curate down. |

Deferred: Eventbrite using a curated organizer and venue list. It is free to try, but it means hand-picking
Toronto organizers, and its terms were not read. Add it after the MVP if the gaps call for it.

Ingestion notes for #1. The file is 247 MB, so stream-parse it (for example with ijson) and filter to
`calendar_date_group >= today`. Group by `submission_id`, read coordinates from `location_gps`, and
re-download it daily at most. Check CKAN `last_refreshed` first to skip unchanged pulls. This is too heavy
for a request-time serverless function, so run it as a scheduled job (GitHub Actions free tier, for
example; that platform choice is not verified here).

---

## 5. Generic venue connector: schema.org JSON-LD, ICS and TEC REST

Probe method: fetch each institution's events listing page and `/robots.txt`, then look for `application/ld+json`
Event types, `.ics`/`webcal:`/`?ical=1` links, RSS `<link>` tags and The Events Calendar (TEC) markers. Also try
`/wp-json/tribe/events/v1/events`, and check one detail page where a link could be extracted.

| Institution | Listing page result | Structured data found | robots.txt (User-agent `*`) | Usable? |
|---|---|---|---|---|
| AGO (ago.ca/events) | **403** to a scripted request | n/a | Drupal defaults | **No.** Blocked, and we won't bypass. It appears once in the City feed. |
| ROM | 200 | **JSON-LD `Event`/`ExhibitionEvent` on detail pages** (startDate, endDate, location, image, offers, eventStatus) | No block on /whats-on | **Conditional.** The terms limit use to fair dealing, so take facts only plus a link, or ask permission. |
| Gardiner Museum | 200 | **TEC REST** (40 total, 4 pages; venue geo and image) and **JSON-LD Event** on detail pages | `Disallow: /*?*`, `Crawl-delay: 3` | **Conditional.** Paging needs `?page=`, which robots disallows, so only the first 10 are usable. Terms not read. |
| Aga Khan Museum | 200 | None (listing appears to be JS-rendered) | `Disallow: /admin/*` only | No data found |
| TIFF (tiff.net/calendar) | **202, empty body** (bot challenge) | n/a | Not retrievable | **No.** It appears twice in the City feed. |
| Massey Hall / Roy Thomson Hall (mhrth.com) | Meta refresh to alliedmusiccentre.mhrth.com | Not checked further | n/a | UNVERIFIED. Likely covered by Ticketmaster (UNVERIFIED). |
| Soulpepper | 200 | None; TEC REST 404 | Allows everything | No data found |
| Canadian Stage | 200 | None on the listing or the `/shows-events/cinderella` detail page | Blocks `/images/`, `/media/`, `/pages/` | No |
| Toronto Botanical Garden | 200 | **TEC REST (9 events, image, categories)** and **9 JSON-LD Events on the listing** | Disallows `/*ical=1` and the month/week/day views. **`/wp-json/` is not disallowed.** | **Yes (REST), subject to the terms (UNVERIFIED).** Not the ICS feed. |
| Evergreen Brick Works | 200 | None; TEC REST 404 | Allows everything | No data found |
| St. Lawrence Market | 200 | None | Short file, no relevant blocks | Not needed: 31 SLM events come through the City feed |
| Distillery District | 200 | WordPress `/feed/` RSS (posts; event content not verified); TEC 404 | Allows everything | Weak |
| Kensington Market BIA | **429** | n/a | Not retrievable | No |
| Harbourfront Centre | 200 | WP `/feed/` RSS; no Event JSON-LD on `/event/a-christmas-carol/`; TEC REST **403** | Allows everything | No structured events. It appears 4 times in the City feed. |
| Waterfront Toronto | 200 | None | Drupal defaults | No |
| TRCA (→ /events-calendar/) | 200 | None; TEC 404 | Disallows `/wp/wp-admin/` only | No data found |
| The Bentway | 404 on /events/ | None | Allows everything | No |
| Royal Conservatory (→ /concerts) | 200 | None on the listing | `Disallow: /admin` | No data found |

**Coverage: 3 of 18 institutions expose machine-readable events** (ROM JSON-LD, Gardiner TEC + JSON-LD,
TBG TEC + JSON-LD). Only **1 (TBG)** is clean on robots without a terms restriction found so far, and its
terms were not read. **0 of 18 expose a usable ICS feed** (TBG's `?ical=1` is robots-disallowed). Three are
blocked outright (AGO, TIFF, Kensington). Detail pages were checked for only 5 sites, so JSON-LD coverage
on the rest is a lower bound.

Connector design caveats:
- **Allowlist per site.** For each site record the terms URL, the robots verdict and the date checked. Re-check
  robots.txt on every run and skip any path that becomes disallowed. Honour `Crawl-delay` (Gardiner: 3 s).
- **Order of preference: TEC REST, then JSON-LD on the listing, then JSON-LD on detail pages.** TEC REST gives
  geo, cost, image and categories in one call.
- **Facts only by default.** Store the title, dates, venue, price and canonical URL. Don't copy descriptions
  or images without permission (ROM's terms prohibit uses beyond fair dealing).
- **Use an honest User-Agent and never get around a 403, 429 or challenge page.**
- **Expect low yield.** At about 3 sites, the connector is a gap-filler, not a pillar. The City feed already
  covers several of these venues.

---

## 6. Rejected, and why

| Source | Reason |
|---|---|
| Meetup | API access needs Meetup Pro (paid). |
| Songkick | License fee, and no hobbyist projects accepted. |
| Bandsintown | Artist-only access; queries by artist, not location. |
| Luma | Needs Luma Plus, and keys only cover your own calendar (no discovery). |
| AllEvents | Sales-gated pricing; trial only. |
| PredictHQ | Free trial only; no free tier listed. |
| Eventbrite search | Endpoint shut down 2019-12-12. Only the per-organizer and per-venue routes remain (deferred, not rejected). |
| blogTO | The ToS bans crawling and spidering and limits content to personal, non-commercial use. Its RSS feed (`/rss/events.xml`) exists but carries no reuse licence. |
| Toronto.com / Torstar | The ToS bans scraping without written consent. |
| NOW Toronto | robots.txt disallows `/wp-json/` and no reuse licence is offered. Its 231 JSON-LD events are not a grant of rights. |
| Destination Toronto | No terms found (404) and no structured data on the listing. Ask for a partnership or feed instead. |
| AGO, TIFF, Kensington BIA sites | Returned 403, a challenge page, or 429 to scripted requests. We won't bypass them. |
| City "Recreational Drop in Programs" | Marked "Will not be Refreshed" (last 2019). |

---

## 7. Open risks and gaps

**Open-data download paths and robots.txt (found in M5 2026-11-30; audited 2026-12-01, City
question open).** The CKAN host `ckan0.cf.opendata.inter.prod-toronto.ca` publishes a robots.txt with
`User-agent: *` · `Disallow: /dataset/*/resource/*/download/*` · `Allow: /api/`. OGL–Toronto grants
use, copying, redistribution and commercial use with attribution, but says nothing about how data may
be retrieved, so it does not settle whether scheduled fetches from `/download/` are acceptable.
Ingestion now reads every dataset that has a DataStore copy through `/api/3/action/datastore_search`:
Parking Occupancy (M5), TPL programs, TPL branches and Neighbourhoods (moved 2026-12-01, parity with
the old files checked on real data). Three datasets have no DataStore copy and are still fetched from
`/download/` URLs: City Festivals & Events (≤ every 6 h, conditional GET, ~248 MB when changed),
Green P 2019 (≈ quarterly, 274 KB, frozen) and the TTC merged GTFS (daily conditional GET, 67.5 MB
quarterly). **Owner decision (2026-12-01): the owner explicitly accepts the risk of fetching these
three from `/download/` URLs for M5.** A question to opendata@toronto.ca is drafted, not sent;
the source-by-source assessment and the draft are in `.claude/plans/m5-release-readiness.md`. If the
City says no: Green P can ship as a manually downloaded copy (the licence allows redistribution);
City events and GTFS would need whatever method the City recommends.

| Risk | Impact | Mitigation |
|---|---|---|
| **The City feed is a single 247 MB file with history included** | Memory and time limits on free hosting; slow daily sync | Stream-parse, filter by date, check `last_refreshed` before downloading. Raise it with the City if it grows. |
| **Over-reliance on City infrastructure** (#1 and #2 both come from the CKAN portal) | A portal outage takes most of the data offline | Keep the last good snapshot and serve stale data with an "as of" timestamp. |
| City feed image URLs unknown | 84% of events have images we can't yet display | Find the URL pattern for `bin_id`/`file_name` (UNVERIFIED). Note that the OGL-Toronto exclusion for third-party rights may cover organizer-submitted images. |
| The Ticketmaster volume and Toronto DMA id are unmeasured | The concert/sports pillar is unproven | Register a free key and measure geoPoint + radius results. Deep paging caps at `size*page < 1000`. |
| Ticketmaster terms: "reasonable periods" caching and removal within 24 hours | Stale or removed events stay visible | Re-sync daily and drop events missing from the latest pull. |
| Ticketmaster rate limit conflict (5 rps vs 2 rps) | Throttling | Design for 2 rps and well under 5,000 calls/day. |
| TPL has no descriptions or coordinates, and generic images | Thin cards | Join branch GeoJSON for coordinates; link to bibliocommons for details. |
| TPL volume is child-heavy | Noise for an adult "what to do" feed | Filter on `Audiences` and `EventTypes`. |
| Venue robots and terms drift | A legal or ethical breach if not re-checked | Re-check robots on every run and the terms quarterly per allowlisted site. |
| Coverage gap: nightlife, small venues, community pop-ups | Weak "pop-ups" and "workshops" beyond TPL | Partnerships (Destination Toronto, blogTO), or user-submitted events later. |

**Not verified (gaps):**
- Ticketmaster pricing (no price is stated anywhere), its Partner Terms and branding guide, and its Toronto event volume.
- Eventbrite API terms and token type for the venue and organization endpoints.
- SeatGeek terms, rate limits and Canadian coverage (portal JS-only; terms page returned 403).
- Universe API scope.
- Meetup Pro price.
- Terms of use for the Gardiner, TBG, Aga Khan, Harbourfront and Distillery sites.
- JSON-LD on detail pages for Aga Khan, Evergreen, Soulpepper, Distillery, TRCA, Waterfront and RCM.
- The TPL-specific attribution wording (the tpl.ca open-data policy page returned 404).
- Contents of the City "Registered Programs and Drop In Courses Offering" dataset.
- Kensington BIA and TIFF robots.txt (the requests were blocked).
