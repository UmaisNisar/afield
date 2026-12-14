# Launch checklist (M8)

Written at the start of M8 (2026-12-13), as ROADMAP asks. Every box is either ticked with where the
evidence lives, or carries the reason it is open and who closes it. "Owner" means a step only the
owner can do (a real device, an account, a judgement).

## 1. Performance (TECHNICAL_ARCHITECTURE §8)

- [x] LCP, Discover cold, Today / Week / Month ≤ 2.5 s (4× CPU, 9 Mbit/s, 150 ms): 1.26–1.37 / 1.57–1.72 / 1.69–1.86 s on 2026-12-13 (TECHNICAL_ARCHITECTURE §8, M8)
- [x] JS on Discover ≤ 150 KB gz, or a documented exception with a CI ratchet so it can't grow silently: **exception**, 186.9 KB (was 197.0; Next + React alone are 132.2), ratchet `npm run check:budget` in `ci-web.yml` with the ceiling in `web/perf-budget.json` (§8, M8)
- [x] Candidate payload per horizon: Today and Week ≤ 60 KB gz; Month's exception still documented: Today 2.3 KB (late evening), Week 53.8 KB, Month 78.5 KB on the local real feed; exception kept in §8
- [x] Ranking ≤ 15 ms for 400 candidates (unit timing test): `slate.test.ts`, `features.test.ts` pass
- [x] Map tab first open measured and recorded (lazy, not budgeted): 454 KB gz, MapLibre 289.6 + worker 148.2 + Map screen ~16.4 (§8, M8)
- [ ] Owner: 60 fps map pan and sheet drags on the iPhone (§3)

## 2. Accessibility

- [x] axe (serious + critical) clean on every route: `/`, `/map`, `/saved`, `/e/[id]`, `/privacy`, `/offline` (`a11y-layout.spec.ts`; `/e/[id]` is a fixture event)
- [x] axe clean with each sheet open: More, Privacy, Surprise (`a11y-sheets.spec.ts`), filter sheet (`filters.spec.ts`, `discover.spec.ts`), map card sheet (`map.spec.ts`)
- [x] Keyboard: every sheet traps focus while open and returns focus to its opener on close (`a11y-sheets.spec.ts`: More, Privacy opened from More, Filters; all sheets are the one shared `Sheet`, a native modal `<dialog>`)
- [x] `prefers-reduced-motion` turns off cross-fades' movement, swipes' slide and sheet springs (`a11y-sheets.spec.ts`: sheets, the feed cross-fade, tab changes; `saved.spec.ts`: swipe; `surprise.spec.ts`: the deal)
- [x] 200 % text size: no clipped or overlapping text at 390 × 844 on the Discover header, capsule, cards, filter sheet, event detail and `/privacy` (`a11y-sheets.spec.ts`; see the audit below for what it covers)
- [ ] Owner: VoiceOver pass on the iPhone (feed, detail, map list alternative, Saved remove)

### Audit outcome (M8 S5, 2026-12-13)

Run with `@axe-core/playwright` in headless Chromium at 390 × 844.

- **axe:** no serious or critical violations on any route or open sheet. The one hit seen,
  `color-contrast` on Surprise's empty slot, was measured while the cards were still fading in;
  the specs now wait for animations to finish before running axe.
- **Focus:** the shared `Sheet` already trapped focus and returned it to the opener. Nothing to fix.
  Past the last control, Tab leaves the dialog for the browser's own UI (the document, in
  headless), then comes back into the sheet. It never reaches the page behind.
- **Reduce Motion:** nothing to fix. The spec records every animated property while it opens
  and closes More, toggles Free and switches horizon. Only opacity animates.
- **200 % text** (root font size doubled; the type scale is in rem). Fixed:
  - The capsule labels overran their items, and the selected "Discover" spilled paper-coloured
    text onto the glass. They are now capped at 14 px, as iOS tab bar labels don't scale.
  - "This month" was cut off. The horizon tabs now scroll sideways.
  - Filter price and walk segments ("Unde…") and category names ("Arts & exhibitio…") were
    truncated. They now wrap.
  - On detail, the "Set where you're starting from" prompt overlapped "Getting there" and the
    walking button. The "Good to know" values ran off the screen. Those terms now sit above their values.
  - Long words in clamped card titles break instead of being cut mid-letter.
- **Cosmetic, left as is (200 %):**
  - Single-line rows stay single-line by design and end in an ellipsis: card meta, transit and
    parking estimates, the filter sheet's walk hint, the neighbourhood picker's current value.
    Card titles still clamp at their line limit.
  - The wordmark and chip glyphs overhang their line boxes by 3–5 px without touching other text.
- **Not covered at 200 %:** Map, Saved, the Surprise and Location sheets. These are for the owner's
  VoiceOver and text-size pass.

## 3. iOS real-device pass (owner)

Install from Safari → Share → Add to Home Screen on https://afield-pink.vercel.app, then:

- [ ] Safe areas: nothing under the notch or the home indicator; status bar legible
- [ ] Discover: switch horizons and filters; header and capsule never move
- [ ] "Big this season" strip shows on Today, Week and Month
- [ ] Filter sheet: walk 10/20/30, price, categories; the feed follows
- [ ] Event detail: directions open Apple Maps; ticket/source links open Safari
- [ ] Map: pan, cluster taps, card sheet detents, back restores the camera
- [ ] Saved: save, swipe to remove, undo; airplane mode → Saved and the last feed still open
- [ ] Location: pre-prompt, allow once, distances appear; Turn off location works
- [ ] Privacy notice and credits open from ⋯ → Privacy

## 4. Privacy and legal

- [x] Plain-language privacy notice in the app (`/privacy`), matching `PRIVACY.md`; linked from ⋯ More and the Privacy sheet, precached for offline (`privacy.spec.ts`)
- [ ] Owner: privacy notice reviewed by someone qualified before any public promotion (PRIVACY.md: "not legal advice")
- [ ] "Delete everything" and "Reset personalisation" covered by e2e (`privacy.spec.ts`)
- [x] No analytics, ad SDKs or trackers (PRIVACY.md §1; CSP allows none)

## 5. Attribution and licences

- [x] Credits list every source shown: City of Toronto (OGL–Toronto) events, TPL, neighbourhoods, TTC GTFS, Green P; ECCC weather; OpenFreeMap / OpenMapTiles / OpenStreetMap / MapLibre; fonts and icons; Google Gemini for AI labels and summaries; Ticketmaster once its data is shown (one list, `components/privacy/Credits.tsx`, in the Privacy sheet and on `/privacy`; Ticketmaster reads "when its events are shown", since the app has no single "Ticketmaster data present" signal)
- [x] Per-event source attribution on detail (`EventDetailView`)
- [x] AI summaries are labelled "Summary written by AI from the listing"
- [x] Owner accepted the CKAN robots.txt risk (2026-12-01); the question to opendata@toronto.ca is drafted, unsent (`.claude/plans/m5-release-readiness.md`)

## 6. Data and monitoring

- [x] Ingestion every 6 h (`ingest.yml`, :17); `health` fails the job when a source has no ok run in 2× its interval
- [x] Alert: a failing ingest job opens the issue "Ingest alert: source health failing" (GitHub emails the owner), comments at most daily, closes on recovery (M8)
- [x] AI enrichment capped at the Gemini free tier, never fails the job (M7)
- [ ] Owner: rotate the Gemini key that was pasted in chat on 2026-12-13 and confirm its project has no billing account

## 7. Security

- [x] Input validation on every API route; HTML sanitised; links `https:` only (TECHNICAL_ARCHITECTURE §6)
- [x] CSP and security headers
- [x] Rate limit: `POST /api/events/by-ids` 30 requests / 60 s per IP (Vercel WAF rule "by-ids rate limit", published 2026-12-14; Hobby includes 1 rule and 1 M checked requests a month)
- [x] Secrets only in Actions secrets and Vercel env; none in the repo

## 8. Cost ($0 hard budget)

- [x] Vercel Hobby, Neon free, GitHub Actions within the private-repo minutes, Gemini free tier, OpenFreeMap
- [x] Nothing in this list has billing enabled; Hobby cannot be billed (over a limit, a feature pauses)

## 9. Deploy and rollback

- [x] Production deploy: Vercel CLI from `web/` (`vercel deploy --prod --scope umais-nisars-projects`), alias afield-pink
- [x] Rollback: `vercel rollback --scope umais-nisars-projects` from `web/`
- [x] Schema changes only through the `db-migrate` workflow (dry run, then apply)

## 10. Optional, not blocking launch

- Ticketmaster: the connector is built (M2); it needs the owner's free key (`gh secret set TICKETMASTER_API_KEY --repo UmaisNisar/afield`). It is the biggest single gain for concerts, sports and big theatre.
- Pull-to-refresh: dropped (M8 plan D1).
