# Map style and assets

## `style.json`: "Afield City paper"

Provenance (checked 2026-11-30):

- Derived from **OpenFreeMap Positron**, fetched from `https://tiles.openfreemap.org/styles/positron`
  (repository `hyperknot/openfreemap-styles`, **MIT**).
- That is a fork of **openmaptiles/positron-gl-style**: code **BSD-3-Clause**, design
  **CC BY 4.0** (© OpenMapTiles), itself derived from CartoDB Basemaps (Stamen and Paul Norman for
  CartoDB, CC BY 3.0).
- Map data: **© OpenStreetMap contributors** (ODbL). Fonts: Noto Sans (SIL OFL 1.1), served by
  OpenFreeMap.

Changes, made by `web/scripts/derive-map-style.mjs` (re-run it to re-derive):

- Recoloured to City paper (DESIGN_SYSTEM §1, MAP_AND_LOCATION §1): paper land `#F5EFE6`, water
  `#C9DDE0`, parks `#DCE5CF`, white streets, muted labels (`--ink-2` / `--ink-3` on a paper halo).
- No sprite: road shields, the airport icon and place dots are removed. Positron has no POI layers.
- Tiles (`https://tiles.openfreemap.org/planet`) and glyphs stay on `tiles.openfreemap.org`.

Attribution required by the licences above is shown by MapLibre's attribution control on the map
("© OpenMapTiles © OpenStreetMap contributors", the two required credits, short enough for one line at phone width; OpenFreeMap says its own credit is optional, so it appears in the list footer and in Privacy → credits instead), restyled small. It rides on the sheet's top edge; at the Expanded detent
the same credit is the list's last row instead.

OpenFreeMap terms: free and keyless, but no automated collection beyond small user-started offline
downloads. The service worker never caches tiles, glyphs or this style's remote resources, and the
e2e tests never request them.

The app reads the style from `NEXT_PUBLIC_MAP_STYLE_URL` (default `/map/style.json`), so a fallback
(e.g. a Protomaps PMTiles extract) is one config change away.

## `vendor/` (git-ignored, generated)

`maplibre-gl-worker.js` is MapLibre GL JS's own worker build (BSD-3-Clause), copied from
`node_modules/maplibre-gl/dist/` by `web/scripts/copy-map-worker.mjs` before `dev` and `build`.
