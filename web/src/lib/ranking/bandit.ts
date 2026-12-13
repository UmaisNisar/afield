import type { SlateBucket } from "@/lib/contracts";
import { rankingConfig } from "./config";
import { unitFor } from "./seed";
import type { BucketCounts } from "./types";

/**
 * Bucket allocation (RECOMMENDATION_ENGINE §5, M6 plan D5): a Beta(1,1)-Bernoulli bandit per
 * bucket, one Thompson sample per bucket drawn from the input's seed (the daily device seed, so it is
 * stable within the going-out day and deterministic in tests), each arm shrunk by its own trial
 * count towards the pooled rate and weighted by the 60/25/15 prior,
 * wildcard clamped to 10–35 %, and the familiar share shrunk towards 0 below c = 0.5 (quality fills
 * what it gives up).
 */

const B = rankingConfig.bandit;
export const ARMS = ["familiar", "adjacent", "wildcard"] as const;
export type Arm = (typeof ARMS)[number];

export type Allocation = Readonly<Record<SlateBucket, number>>;

/** A deterministic stream of uniforms in (0, 1) for one (seed, key). */
function stream(seed: number, key: string): () => number {
  let i = 0;
  return () => {
    // unitFor is in [0, 1); keep it away from 0 for the logs below.
    const u = unitFor(seed, `${key}:${i++}`);
    return u === 0 ? 1 / 0x1_0000_0000 : u;
  };
}

function normal(u: () => number): number {
  // Box–Muller.
  return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** Gamma(shape, 1) for shape ≥ 1 (Marsaglia–Tsang). Beta(1 + s, 1 + f) never needs less. */
function gamma(shape: number, u: () => number): number {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (let tries = 0; tries < 64; tries++) {
    let x: number;
    let v: number;
    do {
      x = normal(u);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const w = u();
    if (w < 1 - 0.0331 * x ** 4 || Math.log(w) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
  return d; // the mode: unreachable in practice (acceptance is > 95 % per try)
}

/** One Beta(a, b) draw (a, b ≥ 1) from the seeded stream. */
export function betaSample(a: number, b: number, seed: number, key: string): number {
  const u = stream(seed, key);
  const x = gamma(a, u);
  const y = gamma(b, u);
  return x / (x + y);
}

/** Thompson samples for the three arms: Beta(1 + successes, 1 + failures). */
export function thompson(counts: Readonly<Record<SlateBucket, BucketCounts>>, seed: number): Record<Arm, number> {
  const out = {} as Record<Arm, number>;
  for (const arm of ARMS) {
    const { trials, successes } = counts[arm];
    const s = Math.max(0, Math.min(successes, trials));
    out[arm] = betaSample(1 + s, 1 + Math.max(0, trials - s), seed, `bandit:${arm}`);
  }
  return out;
}

/** Spread `excess` over the other keys in proportion to their shares (all-zero → equally). */
function rebalance(shares: Record<Arm, number>, fixed: Arm, value: number): void {
  const others = ARMS.filter((a) => a !== fixed);
  const rest = others.reduce((sum, a) => sum + shares[a], 0);
  const target = 1 - value;
  for (const a of others) shares[a] = rest > 0 ? (shares[a] / rest) * target : target / others.length;
  shares[fixed] = value;
}

export interface AllocationDetail {
  allocation: Allocation;
  /** The raw Thompson samples, for tests and debugging. */
  samples: Record<Arm, number>;
  /** The largest per-arm β: how much any arm's own evidence counts against the prior, 0–1. */
  banditWeight: number;
}

/**
 * The share of each bucket at confidence c. Sums to 1. With c = 0 nothing is known: all quality
 * (callers skip allocation then, so the cold-start feed is unchanged).
 */
export function allocate(counts: Readonly<Record<SlateBucket, BucketCounts>>, c: number, seed: number): AllocationDetail {
  const samples = thompson(counts, seed);
  // Each arm is shrunk by its own trials: β = n / (n + 10). Its sample is pulled towards the pooled
  // success rate by (1 − β), and shares follow prior × shrunk sample. An arm with no data sits at
  // the pooled rate, so it keeps its prior weight instead of a uniform Beta(1,1) draw swinging it.
  const trials = ARMS.reduce((sum, a) => sum + Math.max(0, counts[a].trials), 0);
  const wins = ARMS.reduce((sum, a) => sum + Math.max(0, Math.min(counts[a].successes, counts[a].trials)), 0);
  const pooled = (wins + 1) / (trials + 2);
  const betas = {} as Record<Arm, number>;
  const weights = {} as Record<Arm, number>;
  for (const a of ARMS) {
    const n = Math.max(0, counts[a].trials);
    betas[a] = n / (n + B.priorSessions);
    weights[a] = B.prior[a] * (betas[a] * samples[a] + (1 - betas[a]) * pooled);
  }
  const total = ARMS.reduce((sum, a) => sum + weights[a], 0);
  const shares = {} as Record<Arm, number>;
  for (const a of ARMS) shares[a] = total > 0 ? weights[a] / total : B.prior[a];
  const beta = Math.max(...ARMS.map((a) => betas[a]));

  // Wildcard clamp, the rest rescaled to fill the remainder.
  const wild = Math.min(B.wildcardMax, Math.max(B.wildcardMin, shares.wildcard));
  rebalance(shares, "wildcard", wild);

  // Below c = 0.5 the familiar share shrinks linearly towards 0; quality takes what it gives up.
  const keep = c <= 0 ? 0 : Math.min(1, c / B.fullFamiliarFromC);
  const familiar = shares.familiar * keep;
  const allocation: Allocation = {
    familiar,
    adjacent: shares.adjacent,
    wildcard: shares.wildcard,
    quality: shares.familiar - familiar,
  };
  return { allocation, samples, banditWeight: beta };
}

/**
 * The bucket for each of the first `n` positions: at every step, the bucket furthest behind its
 * share (largest share·(k+1) − taken), among those that still have candidates. Ties go in
 * config order. Deterministic.
 */
export function bucketSchedule(allocation: Allocation, n: number, available: Readonly<Record<SlateBucket, number>>): SlateBucket[] {
  const order = rankingConfig.allocation.buckets;
  const taken: Record<SlateBucket, number> = { familiar: 0, adjacent: 0, wildcard: 0, quality: 0 };
  const left = { ...available };
  const out: SlateBucket[] = [];
  for (let k = 0; k < n; k++) {
    let best: SlateBucket | null = null;
    let bestDeficit = -Infinity;
    for (const b of order) {
      if (left[b] <= 0 || allocation[b] <= 0) continue;
      const deficit = allocation[b] * (k + 1) - taken[b];
      if (deficit > bestDeficit + 1e-12) {
        bestDeficit = deficit;
        best = b;
      }
    }
    if (best === null) break;
    out.push(best);
    taken[best] += 1;
    left[best] -= 1;
  }
  return out;
}
