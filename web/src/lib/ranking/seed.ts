import { DAY_BOUNDARY_HOUR } from "@/lib/time/horizon";
import { torontoParts } from "@/lib/time/toronto";

/**
 * Deterministic randomness for the feed (RECOMMENDATION_ENGINE §5). No Math.random anywhere in
 * ranking: same seed + same input ⇒ identical feed.
 */

/** FNV-1a, 32-bit. */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A well-mixed 32-bit value from two inputs (murmur3 finaliser). */
function mix(a: number, b: number): number {
  let h = (a ^ Math.imul(b, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Uniform in [0, 1), fixed for a (seed, key) pair. */
export function unitFor(seed: number, key: string): number {
  return mix(seed >>> 0, hashString(key)) / 0x1_0000_0000;
}

/** Jitter in [−range, +range) for one event under one seed. */
export function jitterFor(seed: number, key: string, range: number): number {
  return (unitFor(seed, key) * 2 - 1) * range;
}

/**
 * The device's seed for the current going-out day (it rolls at 05:00 Toronto, not midnight, so the
 * feed doesn't reshuffle during a night out). `salt` is a per-device random string; the UI adds a
 * pull-to-refresh counter to the result.
 */
export function dailySeed(salt: string, now: Date): number {
  const shifted = new Date(now.getTime() - DAY_BOUNDARY_HOUR * 60 * 60 * 1000);
  const p = torontoParts(shifted);
  return hashString(`${salt}|${p.year}-${p.month}-${p.day}`);
}
