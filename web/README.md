# Afield web (M1 foundation)

Next.js 16 (App Router, Turbopack) + React 19 + TypeScript strict. No Tailwind, no UI kit: design
tokens in `src/styles/tokens.css` (from `docs/DESIGN_SYSTEM.md`) plus CSS Modules.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install dependencies (Node 24) |
| `npm run dev` | Dev server on http://localhost:3000 (the service worker is **not** registered in dev) |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | ESLint (flat config, `eslint-config-next`) |
| `npm run typecheck` | `next typegen` + `tsc --noEmit` |
| `npm test` | Vitest unit tests (`src/**/*.test.ts`) |
| `npm run e2e` | Builds, then runs Playwright against `next start` on port 3210 |
| `npm run icons` | Regenerates the PNG icons in `public/icons/` from `public/icons/icon.svg` |

## Playwright on this machine

`@playwright/test` is pinned to **1.63.0** (and `playwright-core` is pinned to the same version
via `overrides`) so it reuses the installed `chromium_headless_shell-1243`. Use the default
headless Chromium only: never set `channel` (msedge/chrome) and never run headed. Headless Edge
caused Windows account lockouts here.

## Layout

```
src/app/            routes: / (Discover), /map, /saved, /design (style guide), /offline,
                    /api/health, manifest.ts
src/components/     design-system components (chrome, sheet, chips, cards, poster, icons)
src/lib/            discovery-context.ts (URL state), time/toronto.ts (contextual titles)
public/sw.js        hand-written service worker; cache names carry the build id (?v=)
e2e/                Playwright specs
scripts/icons.mjs   icon generator (sharp)
```

The build id comes from `NEXT_PUBLIC_BUILD_ID`, then `VERCEL_DEPLOYMENT_ID`, then
`VERCEL_GIT_COMMIT_SHA`, then a local timestamp (see `next.config.ts`).
