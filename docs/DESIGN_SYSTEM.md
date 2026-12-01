# Design System

**Direction: "City paper."** A warm editorial lifestyle magazine that you can tap. Warm
limestone paper, ink-black serif headlines, image-led layouts, and a single confident accent. It
should read as a well-made city guide, not a SaaS dashboard.

All values are tokens (CSS custom properties) so that dark mode is a token swap, not a redesign.
Tokens live in `web/src/styles/tokens.css` once the frontend exists.

## 1. Colour

### Light (primary)

| Token | Value | Use |
|---|---|---|
| `--paper` | `#F5EFE6` | App background. Warm limestone, never pure white |
| `--paper-raised` | `#FBF8F3` | Cards, sheets, grouped lists |
| `--paper-sunk` | `#ECE4D8` | Inset wells, skeletons, image placeholders |
| `--ink` | `#1C1915` | Headlines, primary text (15.3:1 on paper) |
| `--ink-2` | `#4A443C` | Body secondary (8.4:1) |
| `--ink-3` | `#6F675C` | Meta, captions (4.9:1 on paper) |
| `--rule` | `rgba(28,25,21,.10)` | Hairlines, dividers |
| `--accent` | `#BF3F22` | **Streetcar vermilion.** Primary actions, selected states, the ✦ button. Used sparingly. (4.7:1 on paper, white on it 5.3:1) |
| `--accent-ink` | `#FFFFFF` | Text on accent |
| `--lake` | `#1E5A6A` | Secondary: map water tint, links, "worth the trip" (6.7:1) |
| `--ravine` | `#4B7447` | Outdoor, free, walking (4.7:1) |
| `--marquee` | `#E3A03A` | Time-sensitive: "starts soon", "last chance" (fill only, 2.0:1 as text, so ink on it at 7.8:1) |

Ratios were computed with the WCAG 2.x formula against `--paper`, which is the worse of the two
backgrounds. Every text colour passes 4.5:1 except `--marquee`, which is fill-only.

### Category hues (map markers and small tags only, never large fills)

Eight families keep the map readable. Subcategories don't get their own colours. Every hue gives
≥ 4.0:1 for a white glyph and ≥ 3.5:1 against paper, which clears WCAG's 3:1 for graphical
objects.

| Family | Hue | Covers |
|---|---|---|
| Music & nightlife | `#7A3EB1` | Concerts, DJ, clubs, comedy-at-bars |
| Arts & exhibitions | `#1E5A6A` | Galleries, museums, installations |
| Stage & screen | `#B23A55` | Theatre, dance, film, comedy |
| Food & markets | `#C4642A` | Markets, food festivals, tastings |
| Outdoors & active | `#4B7447` | Parks, walks, sport, cycling |
| Learn & make | `#8A6D1E` | Workshops, talks, classes, library |
| Community & culture | `#2F6FB0` | Festivals, cultural celebrations, neighbourhood events |
| Family | `#C0507A` | Kid-focused |

### Dark (token-ready, not shipped in the MVP)
`--paper #14120F`, `--paper-raised #1D1A16`, `--ink #F2ECE3`, and the accent lifted to `#E8603F`
(re-check contrast when dark mode is built).
Images get a 6 % darkening overlay. The status bar uses `black-translucent`.

## 2. Typography

| Role | Family | Why |
|---|---|---|
| Display / headlines | **Fraunces** (variable: `opsz`, `SOFT`, `WONK`; OFL, Google Fonts) | Warm, slightly playful editorial serif. The `SOFT` axis rounds it for "playful, not childish". |
| UI and body | **Instrument Sans** (variable; OFL, Google Fonts) | Clean grotesk with a little character, readable at 13–17 px, good tabular numerals |

Both are self-hosted via `next/font` (no runtime Google request). Fallback stack: `ui-serif,
Georgia` / `-apple-system, "SF Pro Text", "Segoe UI Variable Text", system-ui, sans-serif`.

| Token | Size / line | Font | Use |
|---|---|---|---|
| `--t-hero` | 34 / 38, opsz 72, SOFT 50, wt 560 | Fraunces | Large titles ("Tonight in Toronto") |
| `--t-feature` | 28 / 32, opsz 48, wt 600 | Fraunces | Feature card title over image |
| `--t-title` | 22 / 27, opsz 30, wt 600 | Fraunces | Block headings, sheet titles. (**M3:** the event detail title uses the `--t-feature` size, 28 / 32 on paper, so it clearly outranks the section labels.) |
| `--t-card` | 17 / 22, wt 600 | Instrument Sans | Card and row titles |
| `--t-body` | 16 / 24, wt 400 | Instrument Sans | Descriptions |
| `--t-meta` | 14 / 19, wt 500, tabular-nums | Instrument Sans | Time · distance · price |
| `--t-micro` | 12 / 16, wt 600, +0.04em tracking, uppercase | Instrument Sans | Eyebrows ("STARTING SOON"), use rarely |

Rules: no text below 12 px (this includes capsule labels and marker counts). Only headlines and card titles are bold. Body is never justified.
The serif is never used below 20 px.

## 3. Spacing and layout

- 4 pt base: `--s-1 4`, `--s-2 8`, `--s-3 12`, `--s-4 16`, `--s-5 20`, `--s-6 24`, `--s-8 32`,
  `--s-10 40`, `--s-12 48`.
- Screen gutter: **20 px** on phones (16 px under 360 px width), plus `env(safe-area-inset-*)`.
- Block rhythm: 32 px between feed blocks, 12 px between rows.
- Content column max 560 px on desktop, centred on paper. The map goes full-bleed with the sheet
  docked left at 400 px wide on ≥ 900 px viewports.

## 4. Shape

| Token | Radius | Use |
|---|---|---|
| `--r-xs` | 6 | Tags, price pills |
| `--r-sm` | 12 | Row thumbnails, inputs |
| `--r-md` | 18 | Standard cards, cluster cards |
| `--r-lg` | 26 | Feature card, sheets (top corners) |
| `--r-pill` | 999 | Chips, capsule navigation, glass circles |

Not everything is rounded: compact rows have **no container**, just a hairline rule between
them. This breaks the "rounded rectangles everywhere" look.

## 5. Elevation and material

| Level | Treatment | Use |
|---|---|---|
| 0 | Flat on paper | Rows, inline content |
| 1 | `0 1px 2px rgba(28,25,21,.06), 0 6px 16px -8px rgba(28,25,21,.18)` | Cards |
| 2 | `0 12px 40px -12px rgba(28,25,21,.28)` | Sheets, Surprise cards |
| Glass | Warm frosted `rgba(251,248,243,.72)` + `blur(20px) saturate(1.4)`, specular rim `inset 0 1px 0 rgba(255,255,255,.6)` + hairline | **Floating controls only:** nav capsule, ✦ button, back/save circles over images, map controls, peek sheet |

Glass rules (carried over from earlier projects' lessons):
- `backdrop-filter` goes on a `::before` behind the content, never on a scroll container.
- Write one var-driven `backdrop-filter` declaration. Tailwind v4 / Lightning CSS drops a
  prefixed + unprefixed pair whose values differ.
- Fallbacks are required: `prefers-reduced-transparency` → opaque `--paper-raised`;
  `@supports not (backdrop-filter)` → the same; `prefers-contrast: more` → solid plus a 1 px ink
  border.
- No nested glass. Content inside glass is flat.

## 6. Card and presentation types

Each type has one job. Don't add a type without a job.

| Type | Job | Anatomy |
|---|---|---|
| **Feature** | "Stop scrolling, look at this" | 4:5 image, bottom scrim, eyebrow reason, serif title, meta line. One per screen. |
| **Standard** | Browse a theme | 3:2 image, title (2 lines max), meta, ♡. 2-up horizontal carousel, card width 72 % of viewport |
| **Row** | Scan quickly ("Starting soon", lists, search) | 64 × 64 thumb, title, meta line, ♡. No container. |
| **Neighbourhood cluster** | "Make an afternoon of it" | Neighbourhood name (serif), static mini map with 3–5 numbered dots, a stacked thumb list, "4 things · all within 8 min walk" |
| **Spontaneous ticket** | Urgency without alarm | Ticket-stub shape (notched edge), large relative time "in 40 min", title, walk time. `--marquee` notch. |
| **Map preview** | Choose from the map | Horizontal: 96 px square image, title, time, walk, price, parking summary. Fixed 216 px height. |
| **Weekly pick** (post-MVP) | Editorial shortlist | Numbered 1–5, serif numerals, a short paragraph each |

## 7. Imagery

- **Image priority:** (1) the event's own image, only where the source's terms allow display
  (today, only Ticketmaster); (2) a curated Wikimedia Commons photo of the *venue*, with credit;
  (3) the typographic poster. Research showed most MVP events land on (2) or (3), so the poster
  must be as considered as a photo. Always show attribution for (1) and (2).
- **Validation at ingestion:** HEAD/GET the image, reject < 600 px wide, aspect outside 0.5–2.5,
  generic placeholders (hash-matched against a known-bad list, e.g. Ticketmaster's default
  artwork), and non-image MIME types. Store width, height and dominant colour.
- **Delivery:** reserved aspect boxes (no layout shift), dominant-colour background while loading,
  responsive `srcset` through the image optimiser chosen in `TECHNICAL_ARCHITECTURE.md`, lazy
  below the fold, `fetchpriority=high` on the Feature image only.
- **Cropping:** `object-fit: cover`, with focal point at centre-top for portrait sources (people's
  faces are usually up top).
- **Fallback posters (no stock photos, ever):** a generated typographic poster with the category
  hue field, a large Fraunces category word ("Jazz", "Market", "Gallery"), and the venue and date
  in Instrument Sans. Honest, on-brand, and never an unrelated stock image.
- Text over images always sits on a gradient scrim of ≥ 45 % ink at the text baseline.

## 8. Confidence states (verified / estimated / unknown)

| State | Visual | Example |
|---|---|---|
| Verified | Normal ink text | "Green P Lot 36 · $3/30 min · 140 m" |
| Estimated | `--ink-2` text + "≈" prefix and an "est." tag on first use | "≈ 12 min walk" |
| Unknown | `--ink-3` italic, says what's unknown | "Parking not listed nearby" |

Never use colour alone to mark these, because the text prefix carries the meaning.

## 9. Iconography

Use a single outline set, **Lucide** (ISC licence), at 1.75 px stroke and sizes 20/24. Add a small
number of custom glyphs (✦ Surprise, the streetcar-front logo mark) drawn on the same grid.
Category markers use simple filled shapes with a white inner glyph, never emoji.

## 10. Motion

| Token | Value | Use |
|---|---|---|
| `--d-fast` | 120 ms | Press states, chip toggles |
| `--d-base` | 200 ms | Cross-fades, horizon switch |
| `--d-slow` | 320 ms | Sheet detent changes, card → detail |
| `--ease-out` | `cubic-bezier(.2,.8,.2,1)` | Most transitions |
| `--ease-spring` | `linear()` spring approximation, ~8 % overshoot | Sheets and the save heart only |

Rules: nothing loops. Nothing animates on scroll except the capsule label width. Only `transform`
and `opacity` animate. Under `prefers-reduced-motion`, everything becomes a ≤ 120 ms opacity fade.

## 11. Interaction states

| State | Treatment |
|---|---|
| Pressed | Scale 0.98 + 4 % ink overlay, 120 ms |
| Focus (keyboard) | 2 px `--accent` ring, 2 px offset. Never removed. |
| Selected chip | Ink fill, paper text |
| Disabled | 40 % opacity, plus a reason when it isn't obvious (e.g. "Walking needs your location") |

## 12. Safe areas and iOS specifics

- `viewport-fit=cover`. All chrome is offset by `env(safe-area-inset-*)`. The capsule sits
  `max(12px, env(safe-area-inset-bottom))` above the bottom edge.
- `apple-mobile-web-app-status-bar-style: default` (light). iOS reads it only at Add to Home
  Screen, so changing it later needs a reinstall.
- `overscroll-behavior: none` on the root, `contain` on sheets. Use the `dvh`/`svh` units and
  never `100vh`.
- Inputs are ≥ 16 px to prevent iOS zoom on focus.
