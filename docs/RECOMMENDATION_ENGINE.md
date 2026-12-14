# Recommendation Engine

A **deterministic, testable baseline** that works with no AI and no account. AI only adds
pre-computed event features at ingestion. It is never called on a feed request.

## 1. Where things run (key decision)

| Piece | Runs on | Why |
|---|---|---|
| Behaviour signals and the interest profile | **The device** (IndexedDB) | Privacy by construction: we hold no behavioural data, so there's nothing to breach, export or delete server-side. "Reset personalisation" is a local wipe. |
| Candidate retrieval (horizon window, quality floor, status) | Next route handler over a Postgres view | Anonymous, so it's **CDN-cached and shared by everyone** |
| Non-personal base score (quality, uniqueness, timing) | The same route, precomputed per candidate | Cheap, cacheable |
| Personal terms, proximity, bandit allocation, diversity, explanations | **The device**, pure TypeScript (`web/src/lib/ranking`) | The profile and location never leave the phone. One implementation for feed, map and Surprise, unit-tested with Vitest. |

This follows from `TECHNICAL_ARCHITECTURE.md` §1 (no always-on API in the MVP). Scoring 400
candidates on a phone takes well under 15 ms.

**Trade-offs accepted:**
- No cross-device profile, and no learning from other users (no collaborative filtering) in the
  MVP.
- Ranking logic is TypeScript rather than C#. Ingestion-side scores (quality, uniqueness) stay in
  .NET.
- The candidate set is capped (≤ 400 per horizon, by base score), so a niche event with a low base
  score can't surface through personal relevance alone. The cap is generous relative to the
  measured volumes (~160 City + TPL + Ticketmaster events a week).

**Alternative rejected for the MVP:** a server-side profile keyed by an anonymous device id. It's
better for future analytics and sync, but it creates personal-data obligations (PIPEDA access,
deletion, retention) before we've proven the product. It can be added later as opt-in sync.

## 2. Signals and weights

Each interaction updates the profile with `weight × recency`. The weights are starting points,
tuned by offline replay (§7).

| Signal | Weight | Notes |
|---|---|---|
| Impression (≥ 50 % visible ≥ 1 s) | ~~+0.02~~ **0 for affinity (M3)** | **Changed in M3:** impressions drive only novelty and the repetition penalty (≥ 3 unengaged), never category affinity or evidence. Scrolling past 77 % library listings must not read as interest in them, and "Why am I seeing this" must not claim the user saved what they only scrolled past. |
| Detail view < 5 s | +0.05 | Bounce |
| Detail view ≥ 15 s or scrolled to Getting there | +0.30 | Meaningful |
| Map marker → card | +0.10 | |
| Save | +1.00 | |
| Unsave | −0.60 | Net small positive overall: they did consider it |
| Share | +0.80 | |
| Ticket / source link out | +1.20 | Strongest pre-attendance intent |
| Directions tap | +1.00 | |
| "Not for me" dismiss | −1.00 | Also hides that event and dampens its venue |
| Confirmed attended (post-MVP prompt) | +1.50 | |
| Post-event 👍 / 👎 | +1.50 / −1.50 | |
| Search / filter use | Context only | Filters shape this session, and repeat usage (≥ 3 sessions) nudges long-term price or distance tolerance |

**Two time scales** separate temporary interest from sustained interest:
- *Short-term* profile: half-life 7 days. A burst of interest in Christmas markets.
- *Long-term* profile: half-life 90 days. Someone who reliably saves jazz.
- Effective affinity = `0.35·short + 0.65·long`, and the short-term share rises when the
  long-term profile has little evidence.

**What M3 implements** (`web/src/lib/ranking`): category affinity only (two half-lives,
`c = min(1, evidence/25)`), dismiss (hide + venue dampening), novelty and repetition from impressions,
timing, quality, uniqueness and urgency. Proximity and weather are 0 (no location until M4). The
bucket allocation, adjacency graph, subcategory/time/price/distance profiles and the bandit are M6.
Library-only theme carousels are skipped (the "At the library" block holds them), and a theme or
block caps one source at 50 % when alternatives exist.

**What M4 adds** (2026-11-30): with an origin (a GPS fix or a chosen start point, see
`MAP_AND_LOCATION.md` §2), `proximity = exp(−walk_min / 25) × 0.8` from the walk estimate. Without
one, `centrality = 0.2 × exp(−km from Union Station / 8)` (2 km → 0.78, 8 km → 0.37, 20 km →
0.08 before the weight): a weak nudge towards where transit converges, never used as an
explanation. The feed re-ranks only when the origin's key changes (no GPS watch, so nothing
reshuffles while reading). New: the walkable filter (`f=walk`, `w` = 10/20/30 min, ignored
without an origin), the "Free & nearby" block (Today and Week, needs an origin, stated-free only,
≤ 20 min walk, ≥ 3 items, rows closest first), the explanation facts "≈ 8 min walk" / "Around the
corner" (≤ 3 min), and `rankList` (flat, filtered, score-ordered, explained) for the map's list. A walk is **never** a card's reason:
it always renders as the estimated walk label ("≈ 8 min walk", estimated style), because a reason
line can't carry the confidence styling (hard rule 1). The table below still lists the old
proximity phrasing as a later option.

**What M5 adds** (2026-11-30): the neighbourhood cluster block ("Make an afternoon / an evening /
a day of it", Today and Week), detected on the device after scoring from the slate's eligible
candidates; rules in `MAP_AND_LOCATION.md` §6. Its events count toward one-event-per-screen and the
≤ 2-per-venue cap; instead of the 50 % source cap it allows library programs at most half (with
two sources the generic cap would limit every mixed cluster to 4); the 40 % category cap doesn't
apply, since a cluster is chosen by place and time. Ranking time with the cluster step: 1.9 ms
for 400 real candidates, 9.9 ms for 1,500.

**What M6 adds** (2026-12-01, plan `.claude/plans/m6-personalisation.md`): each event signal now
records the event's subcategories (≤ 6), stated price band (free, ≤ $25, ≤ $60, > $60, by the
cheapest stated price; unknown and pay-what-you-can have none), the slot's Toronto time of day × weekday/weekend, the venue's City
neighbourhood, and the bucket the card was shown in, where it came from a ranked list. All are
properties of the event, never of the person, and all are optional, so entries from before M6 still
fold by category. Two new signals: directions (walking or transit directions on the event page,
+1.00, at most once per page view) and map marker → card (+0.10). The profile folds subcategory (top 24), price, time of day and
neighbourhood (top 10) with the same weights and two half-lives as category.
`relevance = clamp(0.50·category + 0.20·subcategory + 0.15·time + 0.15·neighbourhood, −1, 1)`; a
dimension with no evidence gives 0 and its weight is not redistributed. `price_fit × 0.3·c` is a
separate term. Cards fall into buckets from a hand-made adjacency graph over the 8 families
(`config.ts`): familiar (affinity ≥ 0.3), adjacent (below that, next to a family ≥ 0.3), wildcard
(the rest with quality ≥ 0.6), quality (everything else, and every card while no family reaches
0.3). The bucket shares come from a Beta(1,1) bandit per bucket: a trial is a session (signals
split at 30-minute gaps) in which a card of that bucket was seen, a success a save, link out or
directions tap on one (on the event's page too, which has no bucket: it counts for the bucket the
same event was shown in earlier that session); one Thompson sample per day from the device seed.
Each arm is shrunk by its own trials (β = n / (n + 10)) towards the pooled success rate and
weighted by the 60/25/15 prior, so an arm with no data keeps its prior weight; wildcard clamped to
10–35 %, and the familiar share shrinking towards 0 below c = 0.5. It orders the head of "More"
and, from c = 0.5, sets the familiar share of the theme blocks (below that a theme fills by score,
so a liked family isn't pushed out of its own theme). Novelty appetite is not a separate number: the wildcard arm plays that role. Surprise
me (UX_DESIGN §3.5) picks Close by (labelled "Downtown" without an origin, since its rule is then
"within 3 km of Union Station"), Something different and Worth the trip from the Week listings
with the same inputs as the feed, only nightlife after 10 pm, one free when a free event can take
a slot honestly, and never an event already shown this session; an empty slot says so. "Why am I
seeing this" names only dimensions with real evidence (≥ 2 weighted interactions, affinity ≥ 0.3),
says "saving" only when a current save from the last 90 days backs the value and otherwise "from
what you've saved, opened or tapped … your feed leans towards", and says "mostly" of a time of day
only when it holds over half of the positive time-of-day lean. Replay over the real week (four
scripted personas; relevance = held-out liked events, a share of each persona's liked events kept
out of the simulated sessions, so never shown or saved): personalised NDCG@10 beats cold start for
every persona (e.g. "music + free" 0.474 vs 0.278 on the ranked list), the wildcard share stays
inside 10–35 % every session, after 100 sessions each persona still sees all 8 families on the
Week feed, and the head of More (its first 40) still spans 5–7 families (the check needs ≥ 4; with
MMR and the wildcard allocation off it drops to 2 for one persona). Ranking 400 candidates with a learned profile: median 2.7 ms; Surprise over 592: 1.2 ms.
**Deliberately not built:** setting (indoor/outdoor), social mode and weather fit, because no
event carries `facts.setting` yet (0 of 308 in the real-data fixture; it waits for M7 enrichment),
so Surprise never claims "indoors, since it's raining"; and distance tolerance, because learning
it means storing the walk distance of every engaged event, which amounts to a location history
that `PRIVACY.md` §2 rules out, so τ stays 25 minutes.

**What M7 adds** (2026-12-02, plan `.claude/plans/m7-ai-enrichment.md`, part B): the candidate
payload carries an optional, ranking-only `features` object (`setting`, `social`, `topics`), built
by `toFeatures` from attributes of any known provenance (`source`, `venue`, `rule:…`, `ai:…`;
ingestion never lets an AI value replace a source/venue one) and validated strictly (the enums,
the 31-topic vocabulary mirrored in `contracts.ts` and checked against the enricher's
`Vocabulary.cs` by a test, 1–3 unique topics). `facts` still holds only source/venue values. Event
signals record the event's features where the card had them (the event page has none: its detail
read model carries facts only), and the profile folds three more dimensions with the same weights
and half-lives: topic affinity (per topic), and an affinity per setting (indoor, outdoor, mixed)
and per social mode (solo-friendly, social), each from its own signals like categories. (Not one
indoor ↔ outdoor axis: with a mostly indoor supply, 6 indoor and 3 outdoor saves made outdoor
−0.76.) `relevance` adds
`0.15·topic + 0.10·setting + 0.10·social` on top of the M6 mix (still clamped to −1…+1), so an
event without features scores exactly as in M6. "Why am I seeing this" names none of the three: an
AI label must not become a statement on screen. `weather_fit` uses the hourly ECCC forecast
(the same `getWeather`, memoised 30 min per instance, that serves `GET /api/weather`). An hour is
bad at ≥ 60 % likelihood of precipitation (any kind: rain, snow, flurries), < −10 °C or > 32 °C. A
slot is judged on representative hours: all-day → 12:00 and 15:00 Toronto on its day (today's for
one already on; those not yet past, else now); otherwise each hour from the start (or now) up to
min(end, start + 3 h). It is bad when more than half of those the forecast covers are bad (reason:
the most common). Outdoor −0.6, indoor +0.2, mixed 0, × 0.3; 0 when the forecast covers none of the
hours or there's no setting. There is no severe-alert input (the parser doesn't read ECCC
warnings), so that condition is not built. Nothing is hidden. **Ranking never waits for the
forecast:** the Discover page ships it with the HTML when it is ready by the time the page is (no
wait of its own; a cold instance ships none), the device rank uses that or the one it has fetched by
then, and a forecast that arrives later never re-ranks the visible feed. Surprise uses whatever is
known when it deals. The weather reason ("Indoors, with rain or snow likely" / "on a bitterly cold
day" / "on a very hot day", by the trigger the score used) reads `facts.setting`, so it needs a
source- or venue-stated indoor setting; an AI setting moves the score but never appears in text,
and Surprise prefers indoor events in bad weather through the score alone. The text is fixed when
the feed is ranked. Replay on the real week is unchanged (it has no `ai:` attributes). A persona
whose taste exists only in synthetic features (outdoor + social, on a labelled synthetic copy of
the week) moves up but not into the top 10: the mean rank of its held-out liked events is 266.5
with the M7 fields, 295.8 without them and 313.5 cold (NDCG@10 0 in all three).

## 3. Profile dimensions

All are bounded and coarse. None infer sensitive attributes (no religion, health, ethnicity or
sexuality signals: cultural or faith events count toward their *category*, e.g. "Community &
culture", never toward a trait of the person).

| Dimension | Shape |
|---|---|
| Category affinity | 8 families → −1…+1 |
| Subcategory affinity | Top 24 subcategories → −1…+1 (sparse) |
| Price tolerance | Distribution over {free, ≤ $25, ≤ $60, > $60} |
| Distance tolerance | Median walk minutes and max engaged distance |
| Time-of-day | {morning, afternoon, evening, late} × {weekday, weekend} |
| Neighbourhood affinity | Top 10 neighbourhoods |
| Setting | indoor ↔ outdoor (−1…+1) |
| Social mode | solo-friendly ↔ group/social (−1…+1) |
| Novelty appetite | 0–1, learned from engagement with adjacent and wildcard slots |
| Evidence | Total weighted interactions (drives the personalisation confidence `c`) |

## 4. Scoring (per occurrence)

```
score = c · relevance
      + timing(h)            × 1.0
      + proximity            × 0.8   (0 if no location; replaced by centrality 0.2)
      + quality              × 0.9
      + uniqueness           × 0.4
      + novelty              × 0.3   (not yet impressed / seen)
      + price_fit            × 0.3·c
      + weather_fit          × 0.3
      + urgency              × 0.3   (ending soon, last date of a run, on-sale today)
      + featured             × 0.25  (the City marks it a headline event; source fact, 2026-12-13)
      − repetition           × 0.5   (impressed ≥ 3×, or the same venue/series already shown)
```

- `c` = personalisation confidence = `min(1, evidence / 25)`. A brand-new user has `c = 0`, so
  ranking is pure quality + timing + proximity + uniqueness, which is the cold-start feed.
- `relevance` = the profile's affinity for the event's category, subcategories, setting, social
  mode and time-of-day bucket (weighted dot product, −1…+1).
- `timing(h)` depends on the horizon:
  - **Today:** peaks for events starting in 30 min – 4 h or on now with ≥ 1 h left. Penalises
    events that started > 1 h ago, except runs, all-day slots and slots ≥ 5 h long (open hours
    you drop into, such as a market open 10–9; `timing.today.dropInMinHours`).
  - **Week:** prefers evenings and weekends, plus events needing booking.
  - **Month:** prefers high-uniqueness, festivals and on-sales, and is flat across dates.
- `proximity` = `exp(−walk_min / τ)` with τ from the profile's distance tolerance (default 25).
  Uses the estimated walk (straight line × 1.3 detour factor at 4.8 km/h) because routing every
  candidate is too expensive and unnecessary.
- `weather_fit`: outdoor events get −0.6 for rain probability ≥ 60 %, temperature < −10 °C or
  > 32 °C, or a severe weather alert. Indoor events get +0.2 in bad weather. **Nothing is
  hidden** because of weather.
- `quality`, `uniqueness`: from the event (`EVENT_DATA_MODEL.md` §5).
- `featured`: 1 when `facts.featured` (attribute `featured` with provenance `source`: the City's
  `featured_event = Yes`), else 0. It lifts the City's own headline picks over an equal one-off
  library program (`.claude/plans/big-events.md`).

Every weight lives in one `rankingConfig` module (`web/src/lib/ranking/config.ts`), not in scattered
constants. Base terms computed at ingestion (`quality`, `uniqueness`) come from .NET and arrive
in the candidate payload.

## 5. Slate composition (diversity and exploration)

Scoring gives a list. A **slate** is what the user sees. Composition runs per block:

1. **Buckets.** Each candidate is tagged:
   - *Familiar*: category affinity ≥ 0.3.
   - *Adjacent*: low direct affinity, but a neighbour of a liked category in a hand-made
     adjacency graph (jazz → live classical → spoken word; markets → food festivals → craft
     fairs). AI can later propose graph edges offline, and a human reviews them.
   - *Wildcard*: everything else with quality ≥ 0.6.
2. **Allocation.** The starting mix is 60 / 25 / 15 (familiar / adjacent / wildcard) when `c ≥ 0.5`.
   With `c < 0.5`, the familiar share shrinks toward 0 and the rest is filled by quality.
   **Adaptive:** the allocation is a per-device Beta-Bernoulli bandit over the three buckets
   (reward = save, link-out or directions within the session). It is clamped so wildcard never
   drops below 10 % or above 35 %.
3. **Diversity re-rank (MMR).** Greedily pick `argmax(score − λ·maxSim(item, picked))` with
   λ = 0.3, where similarity = same category 0.5 + same venue 0.3 + same neighbourhood 0.2.
4. **Hard constraints:** one event per screen, at most 2 from the same venue per screen, at most
   40 % of a block from one category, and possible duplicates never together.
5. **Seeded randomness.** A daily seed per device plus a pull-to-refresh increment adds small
   jitter (±0.05), so the feed feels alive but stays stable within a session.
6. **Big this season** (every horizon, 2026-12-13): a carousel right after the Feature, made of
   featured events only (target 6, at least 2 or no block), with the venue and category caps but
   no source cap (every item is the City's pick). Its cards lead with the featured reason.

## 6. Explanations

Built from the **top two contributing terms** of the actual score, chosen from templates. Never
generated per request by an LLM.

| Top term | Template examples |
|---|---|
| timing (today) | "Starts in 40 min" · "On now until 9 pm" |
| proximity | "8 min walk" · "Around the corner" (≤ 3 min) |
| urgency | "Last weekend" · "Ends Sunday" · "On sale today" |
| uniqueness | "Rarely in Toronto" (only if the source data supports it) · "One night only" |
| relevance | "You might enjoy this" (only when `c ≥ 0.5`) |
| wildcard bucket | "A little outside your usual" · "Something different" |
| weather | "Indoors, with rain or snow likely" (M7: only for a source/venue-stated indoor setting, never an AI one) |
| price | "Free" |
| featured | "Featured on the City of Toronto's events calendar" (source fact only) |

Rules: at most one explanation per card, and only on Feature, Surprise and Wildcard slots plus
1-in-4 standard cards. Never invent the reason. The template's facts come from the same fields
the score used.

## 7. Evaluation

- **Unit tests:** each scoring term against hand-built fixtures, slate constraints as
  property-style tests, and explanation grounding (the explanation's facts match the event).
- **Offline replay:** a scripted synthetic-persona harness (e.g. "jazz + free + east end"). It
  replays interactions and asserts that personalised rank beats cold-start rank on held-out liked
  events (NDCG@10; a share of the persona's liked events kept out of the replay, so never shown or
  saved), and that wildcard share stays inside its clamp.
- **Echo-chamber check:** after 100 simulated sessions, a persona must still see ≥ 4 of the 8
  categories per week. The slate's structure guarantees that on its own, so M6 also checks the
  ranking: the first 40 of More must still span ≥ 4 families.
