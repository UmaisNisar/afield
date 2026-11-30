# Product — Afield (working name)

> **Afield** (adv.): away from home; out in the open. A working name, not a decision.
> Check trademarks and domains before it appears anywhere public.

This file merges the brief's suggested `PRODUCT_VISION.md` and `PRODUCT_REQUIREMENTS.md`. Keeping
them as one document stops the two from drifting apart.

## 1. The question the product answers

**"What should I do today, this week or this month in Toronto?"**

Toronto's events are spread across ticketing sites, venue calendars, city listings and
community pages. Afield gathers them, keeps the good ones, works out where each one is and how to
get there, and presents a short, opinionated selection. Over time it learns what you respond to,
without asking you anything up front.

**The core loop:** discover something → get excited → see how to get there → go.

**What it optimises for:** people leaving the house. It does not optimise for screen time. A
session that ends in 40 seconds with a plan is a success.

## 2. What it is not

| Not | Why it matters for decisions |
|---|---|
| An event directory | We drop and demote listings. Completeness is never a feature. |
| A social network | No profiles, followers, comments or friend graphs. |
| A ticketing platform | We link out to the source and never sell or hold tickets. |
| A chatbot | AI works behind the scenes (classification, enrichment). Natural-language search comes later, and is optional. |
| A dashboard | No stats, counters or charts about your own usage. |

## 3. Who it's for (MVP)

People living in or visiting Toronto who open the app on an iPhone with a vague wish to *do
something*. We design for four moments:

1. **Spontaneous:** "It's 4 pm on Saturday and I'm free." The Today horizon, nearby, starting soon.
2. **Planning:** "What's on this week?" The This Week horizon, things that need tickets or
   coordination.
3. **Anticipation:** "What's coming up?" The This Month horizon, festivals, ticket releases,
   limited runs.
4. **Exploring a place:** "I'm in Leslieville, what's around?" The map, plus neighbourhood clusters.

## 4. Product principles (tie-breakers when decisions conflict)

1. **Fewer, better.** Show five good things before fifty possible things.
2. **Honest data over confident data.** Every travel, parking and price fact is labelled
   *verified*, *estimated* or *unknown*. We never invent popularity, attendance, ratings or
   parking availability.
3. **Useful at first launch.** No questionnaire, no forced sign-up, no forced location prompt.
   A cold-start feed must already be good.
4. **Learn quietly, explain briefly.** Behaviour shapes the feed. Short, grounded reasons
   ("6 min walk · free · ends Sunday") explain it, never marketing copy.
5. **Push outward.** Part of every feed deliberately reaches beyond the user's habits, through
   adjacent and wildcard picks.
6. **The map and the feed are one product.** Same data, same filters, same date horizon, same
   ranking.
7. **$0 first.** Free tiers and open data. Any paid service needs a written reason in
   `TECHNICAL_ARCHITECTURE.md`.

## 5. MVP scope

Ordered by the brief's priorities, with each item reduced to what the MVP actually ships.

| # | Capability | MVP includes | Deferred |
|---|---|---|---|
| 1 | Mobile UX | iPhone-first PWA, design system, floating navigation, light mode | Dark mode (tokens are ready for it), tablet layout |
| 2 | Time horizons | Today / This Week / This Month inside Discover | Custom date picker |
| 3 | Data pipeline | 3–6 verified sources, normalisation, geocoding, dedup, quality, expiry, scheduled sync | Long-tail venue connectors |
| 4 | Discovery feed | Curated, ranked, mixed card types, short reasons | Weekly briefing |
| 5 | Event detail | Image, when, where, price, travel, parking, source link | Post-event feedback |
| 6 | Save | Local-first saves, grouped Upcoming / Past | Account sync across devices |
| 7 | Map | MapLibre map, clustering, draggable bottom sheet, shared filters | Heat or density layers |
| 8 | Markers | Category markers, featured and selected states | Custom per-venue markers |
| 9 | Walking | Labelled walk-time estimate everywhere, plus a walking-directions deep link | Routed walk times (Phase 5), isochrones |
| 10 | Parking | Nearby Green P lots: verified location and capacity, typical peak %, rates labelled as 2019 estimates | Live availability (no public source exists) |
| 11 | Ranking | Deterministic, testable scoring, plus diversity re-ranking | Learned weights |
| 12 | Behaviour | On-device signal capture and interest profile, reset button | Cross-device profile |
| 13 | PWA / iOS | Manifest, icons, safe areas, standalone, offline fallback | Web Push (iOS 16.4+, installed apps only) |
| — | Surprise me | Yes. It is cheap once ranking exists, and it carries the brand. | — |
| — | Search | Simple text search over titles, venues and neighbourhoods | Natural-language search (Phase 7) |
| — | Weather | Outdoor/indoor nudge from a free forecast | Hourly weather in event detail |

### Explicitly out of the MVP
Accounts, social features, comments, reviews, ticket purchase, AI chat, dark mode, push
notifications, multiple cities, organiser submissions and analytics dashboards.

## 6. What success looks like (from the brief's definition, made checkable)

| Brief's outcome | How we check it in the MVP |
|---|---|
| Interesting things immediately | A cold-start feed renders ≤ 2.5 s on a mid-range iPhone over 4G, with ≥ 8 eligible events in Today on a typical weekday |
| "I didn't know this existed" | ≥ 25 % of feed slots come from non-ticketing sources (venues, civic, community) |
| Know distance, walkability, parking | 100 % of geocoded events show a distance; parking shows confidence labels |
| Save and plan | Save works offline and survives a reload; saved events reflect cancellations |
| Recommendations improve | Offline replay test: personalised ranking beats cold-start ranking on held-out saves |
| Something outside habits | ≥ 1 adjacent or wildcard item in every Discover screen above the fold |
| Leave the house | Proxy: rate of ticket / source / directions taps per session (on-device only) |

We have no telemetry server, so "rates" are only observable through the on-device test harness
and our own manual use. That is a deliberate privacy trade-off, documented in `PRIVACY.md`.

## 7. Known risks to the concept

1. **Data supply is the existential risk.** A beautiful feed with 30 Ticketmaster concerts and
   nothing else fails the "I didn't know this existed" test. See `DATA_SOURCE_RESEARCH.md`.
2. **iOS storage eviction.** Safari can wipe script-writable storage (local saves and the
   profile) for sites the user hasn't opened in 7 days. Installed home-screen apps are exempt. So
   local-first saves are safe for installed users and at risk for browser-only users. Mitigation:
   `navigator.storage.persist()`, a gentle install prompt after the first save, and optional sync
   later.
3. **Free-tier cold starts.** A sleeping API makes the first load slow. The web tier must serve
   cached data without waiting for the API (see `TECHNICAL_ARCHITECTURE.md`).
4. **Image rights, which became a design constraint after research.** Of the MVP sources, only
   Ticketmaster supplies images we can display. The City feed's image URLs aren't published, and
   organiser uploads may carry third-party rights. TPL has only generic icons. So **most MVP
   cards will show a Commons venue photo or a typographic poster.** The poster is therefore a
   first-class card face, and "image-led" has to be earned source by source.
5. **Coverage gaps.** Verified, free sources are strong on civic events, festivals, markets,
   library programmes and big ticketed shows. They're weak on nightlife, small venues and
   community pop-ups. Media sites (blogTO, NOW, Toronto.com) forbid scraping. Closing the gap
   needs partnerships or organiser submissions (post-MVP).

## 8. Open product questions

| Question | Default until decided |
|---|---|
| Final product name | "Afield" |
| Do we ever need accounts? | Not for the MVP. Revisit when we add cross-device sync. |
| Include 19+ / nightlife events? | Yes, labelled 19+, with no explicit content |
| Include paid "experiences" (escape rooms, classes) with no fixed date? | No for the MVP. Dated events only. |
