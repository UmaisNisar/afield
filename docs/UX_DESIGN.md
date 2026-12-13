# UX Design — principles, navigation, screens

This merges the brief's suggested `UX_DESIGN_PRINCIPLES.md` with the screen and navigation
architecture. Visual tokens live in `DESIGN_SYSTEM.md`.

**Status:** proposed design direction for review. The HTML design-direction mock (see
`ROADMAP.md`, M0) is the visual companion to this file.

## 0. Resolved design decisions (approved 2026-11-29, before M1)

The owner approved the "City paper" direction. The five questions pinned on the design canvas are
resolved as follows. Each answer keeps the approved look and adds the refinements found while
reviewing the mockups against our own rules.

| # | Question | Resolution | Refinements adopted |
|---|---|---|---|
| 1 | Paper + Fraunces serif + one vermilion accent: right mood? | **Keep.** | Vermilion (`--accent`) appears only on: the ✦ button, the primary call to action, the selected-horizon underline, the focus ring and a saved heart. It is never used as a large surface. Selected chips use ink, not accent. |
| 2 | Floating capsule (Discover · Map · Saved) + detached ✦ | **Keep.** | Capsule labels at 12 px: the mockups used 11 px, which broke the "no text below 12 px" rule. Every item gets a ≥ 44 × 44 pt hit area. In compact mode (scrolling down) only the labels fade and collapse: height, bottom offset and ✦ position never change. The capsule stays visible on every top-level screen, including Map. |
| 3 | Horizons as an underline switch inside Discover | **Keep.** | Built as an ARIA `tablist` (arrow-key roving focus) with 44 pt tall tabs (the mockup's 30 pt was too small). The large title changes with the horizon. Once scrolled, a compact frosted header keeps the switch reachable at a fixed height. Switching never moves the header or the capsule. |
| 4 | Glass only on floating controls | **Keep.** | Glass surfaces are an explicit list: the nav capsule, the ✦ button's halo, circles over images, map controls, the compact scrolled header and the peek sheet. Everything else is opaque. Fallbacks for reduced transparency, high contrast and no `backdrop-filter` ship with the first component. |
| 5 | Rows without containers | **Keep.** | Rows have no box, just a hairline. Standard cards are image + text with no container box either. Only the cluster card, the ticket card, sheets and map previews have a container, because each needs a boundary for its purpose. |

## 1. UX principles

1. **Content is the interface.** Images and headlines carry the screen. Controls stay small,
   floating and few.
2. **One screen, three horizons.** Today, This Week and This Month are a lens on the same Discover
   screen, never three destinations.
3. **Nothing jumps.** Fixed-size chrome, fixed-height sheets with internal scroll, reserved image
   aspect ratios, and skeletons that match the final layout exactly. Switching horizon or filter
   never moves the navigation or the header.
4. **Progressive disclosure.** At most 4 quick filters are visible at once, chosen by context. The
   rest sit behind one "More" chip that opens a sheet.
5. **Ask at the moment of value.** Location is requested on the first tap of "Near me", "Walking
   distance" or Map → locate. It is never requested at launch.
6. **Every fact shows its confidence.** *Verified*, *estimated* and *unknown* are visual states,
   not just footnotes (see `DESIGN_SYSTEM.md` §8).
7. **The map is never the only path.** Everything on the map is also reachable as a list, for
   VoiceOver and for people who don't think spatially.

## 2. Navigation

### Decision: floating capsule (3 destinations) + a detached Surprise button

```
                         ┌──────────────────────────────┐   ┌────┐
 safe-area bottom ───▶   │  Discover    Map    Saved    │   │ ✦  │   ◀── Surprise me
                         └──────────────────────────────┘   └────┘
```

- **Discover** (root) · **Map** · **Saved**. Settings is not a destination: it sits under a small
  "⋯" in Discover's large-title row (privacy, reset personalisation, about, sources and credits).
- **Surprise me (✦)** is a separate circular button beside the capsule, in the spot iOS 26 uses
  for its detached search or action button. Putting it *inside* the capsule as a fake middle tab
  would make it look like a destination, which it isn't. It's an action that opens a sheet.
- The capsule is the only glass surface in the default view (glass on floating controls only).
  It shrinks to icons while scrolling down and expands on scroll up. Its height and position never
  change, only the label width.
- Search: a circular search button in Discover's title row expands into a field in place. Map has
  its own search field in its floating top controls.

**Alternatives considered**

| Option | Why not (for now) |
|---|---|
| Two modes (Discover with a list/map toggle) + Saved in the header | Simpler, but it hides the map, which the brief treats as a core destination, and makes the map feel like a view setting |
| Surprise as a middle tab | Reads as a page, and tab-bar muscle memory expects a destination |
| No tab bar, map-first home (Wallet-style root) | Strong for place browsing, weak for "what's on tonight", which is the main job |

We'll confirm this in usability testing with 3–5 people on real iPhones at M3. A change must keep
the navigation minimal and contextual.

### State preservation
The **date horizon + filters + search query** form one `DiscoveryContext`, stored in the URL
(`?h=week&f=free,walk`). Feed and map both read it. Switching tabs preserves it, and so does
sharing a link or a reload. The map camera (centre, zoom) and the selected event are kept per tab
in session state, so returning to Map restores the exact view.

## 3. Screens

### 3.1 Discover (root)

```
┌─────────────────────────────────────┐
│ status bar (safe area)              │
│ Tonight in Toronto           ⌕  ⋯  │ ◀ large serif title, changes with horizon
│ [Today] This week  This month       │ ◀ horizon switcher, an inline underline control
│ ☀ 4° clear · Free · Near me · More  │ ◀ context line + up to 4 quick filters
│ ┌─────────────────────────────────┐ │
│ │      FEATURE (4:5 image)        │ │ ◀ 1 per horizon: "This one's worth your Saturday"
│ │ Serif title over scrim          │ │
│ └─────────────────────────────────┘ │
│ Starting soon                       │
│ ▢ Title · 7:30 pm · 12 min walk  ♡  │ ◀ compact rows (spontaneous)
│ ▢ …                                 │
│ ┌ Kensington Market this afternoon ┐ │ ◀ neighbourhood cluster card
│ │ mini map · 4 things · ≤ 8 min    │ │
│ └──────────────────────────────────┘ │
│ ┌──────────┐ ┌──────────┐            │ ◀ standard cards, 2-up carousel per theme
│ …                                    │
│ ✦ A little outside your usual        │ ◀ wildcard slot, labelled
└─────────────────────────────────────┘
        [ Discover  Map  Saved ] (✦)
```

**Horizon behaviour**
- The title is contextual: *Tonight in Toronto* / *This afternoon* (Today, by time of day), *This
  week* / *This weekend* (from Thursday afternoon), *This month* / *Coming up in December*.
- Switching horizon cross-fades the feed body only (200 ms). The header and capsule don't move.
  Scroll position resets to the top of the feed, not the top of the page.
- **Blocks per horizon** (the feed is a sequence of typed blocks, each filled by the ranker):

| Block | Today | Week | Month |
|---|---|---|---|
| Feature (1) | ✔ best tonight / now | ✔ best this weekend | ✔ biggest thing worth planning |
| Starting soon (rows) | ✔ | — | — |
| Free & nearby | ✔ (if location) | ✔ | — |
| Neighbourhood cluster | ✔ | ✔ | — |
| Theme carousels (e.g. Live music, Markets, Exhibitions) | 1–2 | 2–3 | 2–3 |
| Ending soon / last chance | ✔ | ✔ | ✔ |
| Plan ahead (on-sale, festivals) | — | ✔ | ✔ |
| Wildcard | ✔ | ✔ | ✔ |

The same event appears at most once per screen. Theme carousels are created only when they have
≥ 3 eligible events. Otherwise the events fall into the general list.

**Empty and thin states.** If a horizon has fewer than 5 eligible events after filters, we say so
plainly ("Quiet one with these filters") and offer the next horizon or removing a filter. No
illustration-of-a-sad-cloud clichés.

### 3.2 Event detail (pushed sheet → full screen)

Opens as a card-to-sheet transition from the tapped card, using a shared image element. Back is a
glass circle top-left, and a swipe down dismisses.

Order of content, top to bottom:
1. Image (3:2, or our poster fallback), save ♡ and share as glass circles over the image.
2. Title (serif), one-line reason if we have one ("Ends Sunday · rarely in Toronto").
3. **When**: date, time range, "starts in 40 min" or "on now", add to calendar (.ics download).
4. **Where**: venue, neighbourhood, mini static map, tap to open Map focused here.
5. **Getting there** (a grouped list): walk time (estimate, labelled, plus a "Walking directions"
   deep link), transit (nearest station and a deep link to directions), parking (nearest Green P
   lots: verified location and capacity, rates marked as 2019 estimates. See
   `MAP_AND_LOCATION.md` §5).
6. **Price**: "Free", "$25–$60", or "Price not listed".
7. **About**: source description, trimmed with a "More". AI-enriched text is marked as a summary:
   an AI summary (`summary_provenance` `ai:…`) sits under the line "Summary written by AI from the
   listing", in italic with an inset rule, apart from source text; at most 140 characters, no toggle,
   so nothing moves. AI labels (topics, setting, social) are never shown.
8. **Get tickets / View on {Source}**: primary button, opens the source. This is the strongest
   intent signal.
9. Nearby: 3 compact rows within a 10-minute walk, same horizon.
10. Source attribution and "last checked 2 h ago".

### 3.3 Map

Full-bleed map under the status bar, with floating controls and no header bar.

```
┌─────────────────────────────────────┐
│ (⌕ Search Toronto…)          (◎)  │ ◀ glass field + locate button
│ [Today ▾] Free · Walk · Outdoor     │ ◀ same DiscoveryContext chips
│                                     │
│        ● ●        ③                 │ ◀ category markers, count clusters
│     ●       ⑫                       │
│                 ★ (featured)        │
├─────────────────────────────────────┤
│ ═══  42 things this week            │ ◀ sheet: PEEK
└─────────────────────────────────────┘
```

The navigation capsule stays visible on Map. Sheet detent heights are measured **above** the
capsule (sheet content has bottom padding equal to the capsule's height + gap), so nothing hides
or moves when you switch tabs.

**Bottom sheet detents (fixed heights, internal scroll, never content-sized):**

| Detent | Height | Content |
|---|---|---|
| Peek | 96 px + safe area | Count + current horizon. Tap or drag to expand. |
| Card | 248 px + safe area | Horizontal swipeable carousel of selected / in-view events: image, time, distance, walk time, price, parking summary |
| Expanded | 88 % of viewport | Ranked list of events in the current viewport, grouped by neighbourhood when zoomed out |

- Tapping a marker selects it (scale and colour state), moves the sheet to *Card* and scrolls the
  carousel to it. Swiping the carousel pans the map to the next event without changing zoom.
- Tapping a cluster zooms to its bounds. At max zoom with co-located events (same venue), it opens
  the carousel with those events.
- "Search this area" never appears as a button. The list updates with the viewport (debounced
  300 ms), and the count text cross-fades without changing height.
- From the card, tapping opens Event detail. Back returns to the same camera, selection and detent.
- **Accessible alternative:** VoiceOver users get a "List view" rotor action. The expanded sheet is
  the list, with each row announced as "title, time, distance, neighbourhood".

### 3.4 Saved

A single scrolling list. No folders.
- **Upcoming**, grouped by day ("Saturday, Dec 5"), with time and venue. **Past** is collapsed.
- A cancelled or changed event shows a quiet inline status ("Cancelled by organiser", "Time
  changed to 8 pm") because saved events are refreshed against the API on open.
- Swipe left to remove (with undo toast). "Show on map" puts all upcoming saves on the Map with a
  saved filter.
- Empty state: one line and a button back to Discover.

### 3.5 Surprise me (✦ sheet)

A medium-height sheet with **three** cards, never one random pick:

| Slot | Rule |
|---|---|
| Close by | Highest score within ~15 min walk (or the central neighbourhoods without location), starting in the next 4 h or ongoing |
| Something different | Best-scoring wildcard: a category the user hasn't engaged with, and quality ≥ 0.6 |
| Worth the trip | High quality + uniqueness, any distance, today or tomorrow |

The rules adapt with weather ("indoors, since it's raining"), time (after 10 pm, nightlife or
nothing) and price (one of the three is free when possible). "Shuffle" draws the next set without
repeats in the session. Opening the sheet uses a short (≤ 300 ms) card-deal animation, replaced by
a fade under Reduce Motion.

## 4. Interaction patterns

| Interaction | Behaviour |
|---|---|
| Save | Optimistic. The heart fills with a 160 ms scale (1 → 1.15 → 1) plus a haptic tick on iOS 26.5+ (native-switch trick, see knowledge base). No toast. |
| Dismiss "Not for me" | Long-press menu on cards/rows. The card collapses, with undo. A strong negative signal. |
| Pull to refresh | Only on Discover. It reruns ranking with a new diversity seed and never shows a full-screen loader. |
| Horizon switch | Cross-fade of the body. The header stays fixed. |
| Feed ↔ Map | Tab switch with no animation on the map (MapLibre stays mounted, hidden), so the switch is instant |
| Card → Detail | Shared-element image transition (View Transitions API with a fallback fade) |
| Loading | Skeletons that match block geometry exactly. Never spinners in content. |
| Errors | Inline, at block level: "Couldn't refresh, showing what we had at 3:10 pm". Cached content stays visible. |
| Offline | The last feed and saves stay visible, with an "Offline · as of 3:10 pm" pill in the title row |

## 5. Accessibility commitments

- Dynamic type: rem-based scale, tested at 200 %. Cards reflow, and text is never clipped inside
  fixed image areas.
- Touch targets ≥ 44 × 44 pt. Chips have 44 pt hit areas even when visually 32 pt.
- Contrast: body text ≥ 4.5:1 on paper, and text over images always on a measured scrim.
- Every image has alt text: the source's alt, or "Photo for {title}", and fallback posters are
  `aria-hidden` with the title in text.
- Reduce Motion: no parallax, deal or scale animations, only opacity.
- The map has a full list alternative (3.3), and markers are not focusable one by one. The list
  is.
