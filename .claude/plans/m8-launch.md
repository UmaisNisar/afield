# M8: Polish and launch

Started 2026-12-13. Owner: "after all is done, finish all the remaining milestones". M8 is the
last roadmap milestone. Ticketmaster (connector built in M2) only needs the owner's free key.

## Scope (ROADMAP M8 + items earlier milestones deferred to M8)

| # | Item | Who | Notes |
|---|---|---|---|
| S1 | Launch checklist (`docs/LAUNCH_CHECKLIST.md`), written first | coordinator | ROADMAP: "written at the start of M8" |
| S2 | Filter sheet behind a "More" chip (UX §1 rule 4): walk threshold 10/20/30 (M4 D9), price, categories | frontend A | URL stays the source of truth (`DiscoveryContext`) |
| S3 | Saved: swipe left to remove, with undo toast (UX §3.4, M4 D9) | frontend A | No layout jump: the row collapses in place, undo restores it at the same index |
| S4 | Privacy notice page `/privacy` (plain language, from `PRIVACY.md`) + credits completed (ECCC weather, Google Gemini for AI labels/summaries, Ticketmaster when its data is shown) | frontend B | Precached so it opens offline; linked from More and the Privacy sheet |
| S5 | Accessibility audit: axe on every route incl. `/e/[id]` and every sheet open; keyboard focus (sheet focus trap and return), reduced motion, 200 % text | frontend B | Fix serious/critical; list the rest |
| S6 | Performance: Discover JS toward ≤ 150 KB gz (route-level splitting, prefetch policy); a CI budget check (ratchet) so it can't grow silently | frontend C | Map lazy chunk measured, not budgeted |
| S7 | Source monitoring alerts: when the ingest health step fails, open (or comment on) one GitHub issue; close it on the next healthy run | coordinator | GITHUB_TOKEN `issues: write`, $0. Failure email stays as backup |
| S8 | Rate limit on `POST /api/events/by-ids` | coordinator | Vercel firewall rule if the Hobby plan has one, else documented as an owner item |
| S9 | iOS real-device pass | **owner** | Checklist section for it |
| S10 | Production deploy | coordinator, after owner try | |

## Decisions (defaults taken; owner can overrule)

- D1 **Pull-to-refresh is dropped**, not deferred: data changes every 6 h, the feed already
  revalidates on open, and a custom pull gesture fights iOS overscroll in a standalone PWA (jank,
  the owner hates jumpiness).
- D2 **Filter sheet is fixed height with internal scroll**; applying a filter cross-fades the feed
  body only (UX rule 3). Quick chips stay ≤ 4 (Free, Near me, + up to one contextual, More).
- D3 **Privacy notice is a page, not a sheet**, so it has a URL to link from a store listing
  or a share. "Not legal advice" review stays an owner item on the checklist.
- D4 **JS budget:** if 150 KB can't be met without breaking offline-first opens, the CI check
  ratchets at the measured value and the exception stays documented.

## Order

1. Merge big-events (PR #7), deploy, re-score (done before M8 starts).
2. S1 + S7 + S8 (coordinator) beside frontend A (S2, S3).
3. frontend B (S4, S5), then frontend C (S6) last, because it measures the final bundle.
4. Review, full verification, owner try, then commit/PR/merge/deploy.

## Outcome

(filled at the end)
