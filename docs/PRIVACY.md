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
| Interaction log (event id, signal type, timestamp) | IndexedDB | Rolling 180 days, then folded into the profile | No |
| Interest profile (§3 of `RECOMMENDATION_ENGINE.md`) | IndexedDB | Until reset | **No.** Ranking runs on the device. |
| Saved event ids | IndexedDB | Until removed | Ids only, when refreshing saved events' status |
| Location | Memory only | Current session | **No.** Distances are computed on the device. Directions deep links pass only the *destination*. |
| DiscoveryContext (horizon, filters) | URL + sessionStorage | Session | Yes (query string). Not personal. |
| Server logs | Host (Vercel) | Per platform default | Request path, status, latency. No personal payloads exist to log. |
| Error reports (if added) | Third party | Per vendor | Must scrub URL coordinates and bodies. Opt-in vendor choice documented in architecture. |

There is **no** analytics SDK, ad SDK, fingerprinting or third-party tracking pixel. Fonts are
self-hosted. Map tiles come from OpenFreeMap, so the tile server sees the viewer's IP and which
tiles (roughly, which part of Toronto) they view. This is the one third-party request that reveals
browsing area, and it's disclosed in the privacy notice. Self-hosting PMTiles would remove it.

## 2. What we never do

- Infer or store sensitive attributes (health, religion, ethnicity, sexuality, politics, finances).
  Cultural and faith events count toward a *category*, never toward a trait of the person.
- Use a location history. We use only the current position, only while the app is open.
- Share or sell any data.
- Send the profile to an LLM.

## 3. User controls (in "⋯ → Privacy")

- **"Why am I seeing this?"** shows the top profile dimensions in plain words ("You've been saving
  live music and free things in the east end").
- **Reset personalisation** wipes the interaction log and profile, and leaves saves intact.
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
