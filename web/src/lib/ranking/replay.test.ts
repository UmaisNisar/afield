import { describe, expect, it } from "vitest";
import { rankingConfig } from "./config";
import { weekInput, weekNow, weekReal } from "./__fixtures__/make";
import {
  FEATURE_PERSONA,
  PERSONAS,
  curatedCategories,
  evaluate,
  replay,
  withSyntheticFeatures,
  withoutFeatureFields,
  type Ndcg,
  type ReplayResult,
} from "./__fixtures__/replay";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";
import { composeFeedDetailed, rankList } from "./slate";
import type { SignalSummary } from "./types";

/**
 * The M6 exit criterion (plan D8, RECOMMENDATION_ENGINE §7): scripted personas over the real week.
 *   1. personalised NDCG@10 > cold-start NDCG@10 on held-out liked events, for every persona (a share
 *      of the persona's liked events kept out of the simulated sessions, so never shown or saved);
 *   2. the wildcard share stays inside its clamp, every session;
 *   3. echo-chamber check: after 100 simulated sessions each persona still sees ≥ 4 of the 8 families.
 *      The slate's structure (themes, the wildcard block, caps) guarantees that much on its own, so
 *   4. the ranking itself is checked too: the head of More (its first 40, the MMR + allocation part)
 *      still spans ≥ 4 families. Measured 2026-12-01 on the real week: 5–8 on the real code; 2 for
 *      "learn-make evenings" (every seed) with MMR (λ 0) and the wildcard allocation (clamp 0) off.
 *
 * NDCG is the mean over three replays (harness seeds 1, 2, 3: different held-out splits and save
 * draws). One replay's held-out set is 10–30 events, so a single seed is too noisy to judge by.
 */

const SESSIONS = 100;
const SEEDS = [1, 2, 3];
const B = rankingConfig.bandit;
const cache = new Map<string, ReplayResult>();
const run = (name: string, seed: number) => {
  const key = `${name}|${seed}`;
  let r = cache.get(key);
  if (!r) {
    r = replay(PERSONAS.find((p) => p.name === name)!, SESSIONS, seed);
    cache.set(key, r);
  }
  return r;
};
const mean = (xs: readonly Ndcg[]): Ndcg => ({
  personalised: xs.reduce((s, x) => s + x.personalised, 0) / xs.length,
  coldStart: xs.reduce((s, x) => s + x.coldStart, 0) / xs.length,
});
const fmt = (n: Ndcg) => `${n.personalised.toFixed(3)} vs cold ${n.coldStart.toFixed(3)}`;

describe.each(PERSONAS.map((p) => p.name))("replay: %s", (name) => {
  it("has enough taste in the real week to learn from and to hold out", () => {
    for (const seed of SEEDS) {
      const r = run(name, seed);
      expect(r.liked.size).toBeGreaterThanOrEqual(15);
      expect(r.heldOut.size).toBeGreaterThanOrEqual(3);
      expect(r.savedIds.size).toBeGreaterThanOrEqual(5);
      // Personalisation actually engaged: past the c = 0.5 bar by the end.
      expect(r.sessions.at(-1)!.c).toBeGreaterThanOrEqual(0.5);
    }
  }, 30_000); // runs (and caches) the three 100-session replays: ~5 s under a full parallel run

  it("personalised NDCG@10 beats cold start on held-out liked events (ranked list and the Week feed as read)", () => {
    const evals = SEEDS.map((seed) => evaluate(run(name, seed), seed));
    const ranked = mean(evals.map((e) => e.ranked));
    const reading = mean(evals.map((e) => e.reading));
    console.info(`${name}: NDCG@10 ranked ${fmt(ranked)}; reading order ${fmt(reading)}`);
    expect(ranked.personalised).toBeGreaterThan(ranked.coldStart);
    expect(reading.personalised).toBeGreaterThan(reading.coldStart);
  });

  it("keeps the wildcard share inside 10–35 % every session, in the allocation and in More's head", () => {
    const r = run(name, SEEDS[0]!);
    let allocated = 0;
    for (const s of r.sessions) {
      if (s.wildcardShare === null) continue;
      allocated += 1;
      expect(s.wildcardShare).toBeGreaterThanOrEqual(B.wildcardMin - 1e-9);
      expect(s.wildcardShare).toBeLessThanOrEqual(B.wildcardMax + 1e-9);
      // What the head of More actually holds: never over the clamp while anything else could fill it;
      // at least the floor once c ≥ 0.5 (below it the quality share is filled by score), whenever
      // the pool has the wildcards.
      const cap = Math.ceil(B.wildcardMax * s.moreHeadSize);
      if (s.moreOtherAvailable >= s.moreHeadSize - cap) expect(s.moreHeadWildcard).toBeLessThanOrEqual(cap);
      const floor = Math.floor(B.wildcardMin * s.moreHeadSize);
      if (s.moreWildcardAvailable >= floor && s.c >= B.fullFamiliarFromC) expect(s.moreHeadWildcard).toBeGreaterThanOrEqual(floor);
    }
    expect(allocated).toBeGreaterThan(SESSIONS / 2);
  });

  it("still shows ≥ 4 of the 8 families on the Week feed after 100 sessions", () => {
    for (const seed of SEEDS) {
      const r = run(name, seed);
      const feed = composeFeedDetailed(weekInput({ signals: r.signals, saved: r.savedIds, seed }));
      const shown = curatedCategories(feed);
      if (seed === SEEDS[0]) console.info(`${name}: ${shown.size} families on the curated Week feed (c = ${feed.c.toFixed(2)})`);
      expect(shown.size).toBeGreaterThanOrEqual(4);
    }
  });

  it("the ranking itself doesn't narrow: More's first 40 still span ≥ 4 families after 100 sessions", () => {
    for (const seed of SEEDS) {
      const r = run(name, seed);
      const feed = composeFeedDetailed(weekInput({ signals: r.signals, saved: r.savedIds, seed }));
      const head = feed.blocks.find((b) => b.kind === "more")!.items.slice(0, rankingConfig.slate.moreMmrDepth);
      const families = new Set(head.map((i) => i.candidate.category)).size;
      if (seed === SEEDS[0]) console.info(`${name}: ${families} families in the first ${head.length} of More`);
      expect(families).toBeGreaterThanOrEqual(4);
    }
  });
});

/**
 * M7: the real week has no ai: labels yet, so this replays a persona whose taste lives only in the
 * features (outdoor + social, any family) over a SYNTHETIC-LABEL copy (withSyntheticFeatures). With
 * per-value setting / social affinities (review 5b) the lift is small: about 0.18·c for an outdoor,
 * social event, not enough for the top 10 of 592 (NDCG@10 is 0 with or without the M7 fields). So
 * the check is the mean rank of the held-out liked events: better with the M7 fields than without.
 */
describe("replay (synthetic features): outdoors & social", () => {
  const candidates = withSyntheticFeatures(weekReal.candidates);
  it("the setting / social dimensions move a taste the M6 dimensions can't see up the ranked list", () => {
    const meanRank = (signals: SignalSummary, held: ReadonlySet<string>, saved: ReadonlySet<string>, seed: number) => {
      const profileOnly: SignalSummary = { ...signals, unengagedImpressions: new Map(), engaged: new Set() };
      const ids = rankList(weekInput({ candidates, signals: profileOnly, seed })).map((i) => i.candidate.id).filter((id) => !saved.has(id));
      const ranks = ids.flatMap((id, i) => (held.has(id) ? [i] : []));
      return ranks.reduce((a, b) => a + b, 0) / ranks.length;
    };
    const runs = SEEDS.map((seed) => {
      const r = replay(FEATURE_PERSONA, SESSIONS, seed, candidates);
      return {
        m7: meanRank(r.signals, r.heldOut, r.savedIds, seed),
        m6: meanRank(summariseSignals(withoutFeatureFields(r.log), weekNow), r.heldOut, r.savedIds, seed),
        cold: meanRank(EMPTY_SIGNALS, r.heldOut, r.savedIds, seed),
      };
    });
    const avg = (k: "m7" | "m6" | "cold") => runs.reduce((a, r) => a + r[k], 0) / runs.length;
    console.info(`${FEATURE_PERSONA.name}: mean rank of held-out liked events ${avg("m7").toFixed(1)} with M7 fields; ${avg("m6").toFixed(1)} without; ${avg("cold").toFixed(1)} cold`);
    for (const r of runs) expect(r.m7).toBeLessThan(r.m6);
    expect(avg("m7")).toBeLessThan(avg("cold"));
  }, 60_000);
});
