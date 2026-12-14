# Privacy

**Stance:** we can't leak, sell or mishandle behavioural data we never collect. The MVP has no
accounts and holds no per-person data on the server.

Applicable law for a Canadian consumer app: PIPEDA (federal) and the evolving federal privacy
bills. This document is an engineering design, **not legal advice.** A short plain-language
privacy notice ships with the MVP, and getting it reviewed before any public launch is a roadmap
item.

## 1. Data inventory

| Data | Where | Retention | Leaves the device? |
|---|---|---|---|
| Interaction log: signal type, time, and for event signals the event id, its category and venue name. **M6 adds**, per event signal and all about the *event*: its source subcategories (at most 6, ≤ 64 characters each), its stated price band (free, ≤ $25, ≤ $60, > $60, or none when unknown), the time of day of the slot shown (e.g. "weekend evening", or none), the venue's City neighbourhood, and the bucket the card was shown in (familiar, adjacent, wildcard or quality) when it came from a ranked list. **M7 adds**, also about the *event* and only when its card carried them: up to 3 topics from the fixed 31-topic vocabulary, its setting (indoor, outdoor or mixed) and its social mode (solo-friendly or social), labels made at ingestion (possibly by AI) from public listing fields. Never the person's position or the walk distance. Types: impression, detail view, long view, save, unsave, source/ticket link out, directions tap (walking or transit, M6), map marker → card (M6), "Not for me" and its undo. Search and filter use are logged with **no query text, no event and none of the M6 or M7 fields**. Each entry is rebuilt field by field on write; unknown values are dropped. | IndexedDB (`afield` → `signals`) | Rolling 180 days, capped at 5,000 entries; older entries are deleted, not kept anywhere (the profile is folded from the log on each change) | No |
| Interest profile (§3 of `RECOMMENDATION_ENGINE.md`): affinity for categories, subcategories, price bands, times of day and neighbourhoods, and (M7) topics, settings (indoor, outdoor, mixed) and social modes (solo-friendly, social); dismissed events and venue dampening; the bandit's per-bucket counts (M6) | Memory, recomputed from the log | Same as the log | **No.** Ranking runs on the device. |
| Saved events: id plus a snapshot (title, category, venue, neighbourhood, next time, price) so Saved works offline, and the last refreshed status | IndexedDB (`saves`) | Until removed | Ids only, when refreshing saved events' status (`POST /api/events/by-ids`) |
| Settings: personalisation on/off, a random device salt (seeds the daily feed shuffle; never sent) | IndexedDB (`settings`) | Until "Delete everything" | No |
| Last good candidate list per horizon (public event data, for offline) | IndexedDB (`snapshots`) and the service worker cache | Replaced by each newer refresh; cleared by "Delete everything". The service worker cache is also dropped on a new deploy; the IndexedDB copy is not | No |
| Location (GPS fix) | Memory only, rounded to 3 decimals (~110 m). Taken once per tap, never watched. | Until the page closes, "Turn off location" or "Delete everything" | **No.** Distances and ranking are computed on the device; no coordinate goes into any request, URL, log or signal. Directions deep links pass only the *destination*. |
| Location choices (M4): "location.enabled" (the user turned location on, so a later session may take one silent fix while the browser reports the permission as already granted) and "location.startFrom" (the id of a chosen start point: Union Station or a City neighbourhood) | IndexedDB (`settings`) | Until changed, "Turn off location" (flag) or "Delete everything" | No. Never a coordinate. |
| DiscoveryContext (horizon, filters) | URL + sessionStorage | Session | Yes (query string). Not personal. |
| Surprise me: ids of events the ✦ sheet has shown, so Shuffle doesn't repeat one (M6) | sessionStorage (`afield.surprise.shown`, at most 500 ids) | The browser tab's session; removed by "Reset personalisation", cleared by "Delete everything" | No |
| Map view (camera centre and zoom, selected event, sheet detent) | sessionStorage (`afield.map.v1`) | The browser tab's session; cleared by "Delete everything". Not saved while the view is the result of "Show my location", and cleared when location is turned off, so it never holds the GPS fix | No |
| Search text | Sent to our server (`GET /api/search?q=`) to find matching events, and kept in the page address (`?q=`) so back/reload keep the search | Not stored by us; it appears in the host's request logs and the CDN cache key for that query | Yes: the words typed, with no account or device id attached |
| Server logs | Host (Vercel) | Per platform default | Request path (including `?q=` search words and `?h=`/`?c=`/`?n=` filters), status, latency. No other personal payloads exist to log. |
| Error reports (if added) | Third party | Per vendor | Must scrub URL coordinates and bodies. Opt-in vendor choice documented in architecture. |

There is **no** analytics SDK, ad SDK, fingerprinting or third-party tracking pixel. Fonts are
self-hosted. Map tiles come from OpenFreeMap, so the tile server sees the viewer's IP and which
tiles (roughly, which part of Toronto) they view. This is the one third-party request that reveals
browsing area, and it's disclosed in the privacy notice. Self-hosting PMTiles would remove it.
Event images (Ticketmaster's, when its events are shown) load straight from the source's image
server, which sees the viewer's IP and which images load; the notice discloses this too (M8).
Proxying images through our own host would remove it.

## 2. What we never do

- Infer or store sensitive attributes (health, religion, ethnicity, sexuality, politics, finances).
  Cultural and faith events count toward a *category*, never toward a trait of the person.
- Use a location history. We use only the current position, only while the app is open.
- Share or sell any data.
- Send the profile to an LLM.

## 3. User controls (in "⋯ → Privacy")

- **"Why am I seeing this?"** shows the top profile dimensions in plain words ("You've been saving
  music & nightlife events and free things around Kensington-Chinatown, mostly on weekend evenings";
  "mostly" only when that time of day holds over half of the time-of-day lean).
  M6: a dimension is named only with real evidence of its own (≥ 2 weighted interactions, affinity
  ≥ 0.3, and c ≥ 0.5 overall). "Saving" is said only of what a standing save from the last 90 days
  backs; anything else is described as what the feed leans towards "from what you've saved,
  opened or tapped in Afield", which is true of every signal that can add to it.
  Impressions never count. With too little evidence, or personalisation off, it says so instead.
- **Reset personalisation** wipes the interaction log and with it the profile and the bandit's
  counts (both are folded from the log, nothing else is stored), forgets what Surprise has shown
  this session, and leaves saves intact.
- **Delete everything** wipes saves, profile, caches and the service worker cache.
- **Personalisation off** switches to the cold-start feed: signals stop being recorded, and
  existing data is kept until reset.
- **Location:** state shown, plus how to revoke it in iOS Settings (a web page can't revoke the
  permission itself).

## 4. When this changes

Adding accounts or sync, server-side analytics, or AI over user text (natural-language search)
each requires updating this file **before** building: a new inventory row, a lawful-basis note,
retention, and a deletion path. Natural-language search queries would be sent to an AI provider,
so the provider's data-retention terms must be checked and linked here first.
