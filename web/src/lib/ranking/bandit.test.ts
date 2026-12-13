import { describe, expect, it } from "vitest";
import type { SlateBucket } from "@/lib/contracts";
import { allocate, betaSample, bucketSchedule, thompson, type Allocation } from "./bandit";
import { rankingConfig } from "./config";
import { EMPTY_SIGNALS } from "./signals";
import type { BucketCounts } from "./types";

const B = rankingConfig.bandit;
type Counts = Record<SlateBucket, BucketCounts>;
const counts = (f: [number, number], a: [number, number], w: [number, number]): Counts => ({
  familiar: { trials: f[0], successes: f[1] },
  adjacent: { trials: a[0], successes: a[1] },
  wildcard: { trials: w[0], successes: w[1] },
  quality: { trials: 0, successes: 0 },
});
const sum = (a: Allocation) => a.familiar + a.adjacent + a.wildcard + a.quality;

describe("Thompson sampling", () => {
  it("is deterministic for a seed and varies across seeds", () => {
    const c = counts([20, 8], [10, 3], [5, 1]);
    expect(thompson(c, 42)).toEqual(thompson(c, 42));
    const draws = new Set([1, 2, 3, 4, 5].map((seed) => thompson(c, seed).familiar.toFixed(6)));
    expect(draws.size).toBe(5);
  });

  it("Beta(a, b) draws have the right mean and stay inside (0, 1)", () => {
    for (const [a, b] of [
      [1, 1],
      [9, 3],
      [2, 30],
    ] as const) {
      const xs = Array.from({ length: 4000 }, (_, i) => betaSample(a, b, i, "t"));
      const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
      expect(mean).toBeCloseTo(a / (a + b), 1);
      expect(Math.min(...xs)).toBeGreaterThan(0);
      expect(Math.max(...xs)).toBeLessThan(1);
    }
  });
});

describe("allocate (plan D5)", () => {
  it("with no history is exactly the 60/25/15 prior at c ≥ 0.5", () => {
    const { allocation, banditWeight } = allocate(EMPTY_SIGNALS.bandit, 1, 7);
    expect(banditWeight).toBe(0);
    expect(allocation).toEqual({ familiar: 0.6, adjacent: 0.25, wildcard: 0.15, quality: 0 });
  });

  it("always sums to 1, and the wildcard stays within 10–35 % however lopsided the evidence", () => {
    const cases = [
      counts([200, 0], [200, 0], [200, 200]), // wildcards always win
      counts([200, 200], [200, 200], [200, 0]), // wildcards never win
      counts([0, 0], [0, 0], [500, 500]),
      counts([500, 500], [0, 0], [0, 0]),
    ];
    for (const c of cases) {
      for (let seed = 0; seed < 50; seed++) {
        for (const conf of [0.1, 0.5, 1]) {
          const { allocation } = allocate(c, conf, seed);
          expect(sum(allocation)).toBeCloseTo(1, 9);
          expect(allocation.wildcard).toBeGreaterThanOrEqual(B.wildcardMin - 1e-12);
          expect(allocation.wildcard).toBeLessThanOrEqual(B.wildcardMax + 1e-12);
        }
      }
    }
    expect(allocate(cases[0]!, 1, 1).allocation.wildcard).toBeCloseTo(B.wildcardMax);
    expect(allocate(cases[1]!, 1, 1).allocation.wildcard).toBeCloseTo(B.wildcardMin);
  });

  it("learns: a bucket that keeps winning gains share over the prior; one that never wins loses it", () => {
    const adjWins = counts([60, 3], [60, 40], [60, 6]);
    const shares = Array.from({ length: 20 }, (_, seed) => allocate(adjWins, 1, seed).allocation.adjacent);
    expect(Math.min(...shares)).toBeGreaterThan(B.prior.adjacent);
    const famLoses = counts([60, 0], [60, 30], [60, 30]);
    expect(allocate(famLoses, 1, 3).allocation.familiar).toBeLessThan(B.prior.familiar);
  });

  it("an arm with no data keeps its prior weight: one arm's evidence doesn't swing the others", () => {
    const onlyWild = counts([0, 0], [0, 0], [30, 3]);
    const all = Array.from({ length: 200 }, (_, seed) => allocate(onlyWild, 1, seed).allocation);
    const familiar = all.map((a) => a.familiar);
    const adjacent = all.map((a) => a.adjacent);
    // The familiar : adjacent ratio is exactly the prior's; only the wildcard's own draw moves them.
    for (const a of all) expect(a.familiar / a.adjacent).toBeCloseTo(B.prior.familiar / B.prior.adjacent, 9);
    expect(Math.min(...familiar)).toBeGreaterThan(B.prior.familiar - 0.1);
    expect(Math.max(...familiar)).toBeLessThan(B.prior.familiar + 0.05);
    expect(Math.min(...adjacent)).toBeGreaterThan(B.prior.adjacent - 0.045);
    expect(Math.max(...adjacent)).toBeLessThan(B.prior.adjacent + 0.03);
  });

  it("below c = 0.5 the familiar share shrinks linearly towards 0 and quality takes the rest", () => {
    const full = allocate(EMPTY_SIGNALS.bandit, 0.5, 1).allocation;
    const half = allocate(EMPTY_SIGNALS.bandit, 0.25, 1).allocation;
    const none = allocate(EMPTY_SIGNALS.bandit, 0, 1).allocation;
    expect(half.familiar).toBeCloseTo(full.familiar / 2);
    expect(half.quality).toBeCloseTo(full.familiar / 2);
    expect(half.adjacent).toBe(full.adjacent);
    expect(none.familiar).toBe(0);
    expect(none.quality).toBeCloseTo(full.familiar);
  });
});

describe("bucketSchedule", () => {
  const plenty = { familiar: 99, adjacent: 99, wildcard: 99, quality: 99 };
  const prior: Allocation = { familiar: 0.6, adjacent: 0.25, wildcard: 0.15, quality: 0 };

  it("follows the shares position by position", () => {
    const s = bucketSchedule(prior, 40, plenty);
    const n = (b: SlateBucket) => s.filter((x) => x === b).length;
    expect(s).toHaveLength(40);
    expect([n("familiar"), n("adjacent"), n("wildcard"), n("quality")]).toEqual([24, 10, 6, 0]);
    // Every prefix stays within one item of its share.
    for (let k = 1; k <= 40; k++) {
      const head = s.slice(0, k);
      expect(Math.abs(head.filter((x) => x === "wildcard").length - 0.15 * k)).toBeLessThanOrEqual(1);
    }
  });

  it("skips a bucket that has run out, and stops when nothing with a share is left", () => {
    const s = bucketSchedule(prior, 10, { familiar: 2, adjacent: 99, wildcard: 99, quality: 0 });
    expect(s.filter((x) => x === "familiar")).toHaveLength(2);
    expect(s).toHaveLength(10);
    expect(bucketSchedule(prior, 10, { familiar: 1, adjacent: 0, wildcard: 0, quality: 50 })).toEqual(["familiar"]);
  });
});
