/** The map sheet's detent snapping (UX_DESIGN §3.3). Pure: heights in px, velocity in px/ms. */
import type { Detent } from "./session";

export type DetentHeights = Readonly<Record<Detent, number>>;

/** How far ahead (ms) a release's velocity carries the sheet before picking the nearest detent. */
export const FLING_MS = 180;

/**
 * The detent to settle on after a drag ends at `visible` px of sheet, moving at `velocity`
 * (positive = downward, so the sheet is shrinking). Only `allowed` detents are candidates.
 */
export function snapDetent(
  visible: number,
  velocity: number,
  heights: DetentHeights,
  allowed: readonly Detent[],
): Detent {
  const projected = visible - velocity * FLING_MS;
  let best: Detent = allowed[0] ?? "peek";
  let bestDistance = Infinity;
  for (const d of allowed) {
    const distance = Math.abs(heights[d] - projected);
    if (distance < bestDistance) {
      best = d;
      bestDistance = distance;
    }
  }
  return best;
}

/** Clamps a dragged height between the smallest and largest allowed detents (no overscroll). */
export function clampVisible(visible: number, heights: DetentHeights, allowed: readonly Detent[]): number {
  const values = allowed.map((d) => heights[d]);
  return Math.min(Math.max(...values), Math.max(Math.min(...values), visible));
}

/** The next detent up for a tap or a keyboard "expand" (peek → card when allowed → expanded). */
export function nextDetentUp(current: Detent, allowed: readonly Detent[]): Detent {
  const order: Detent[] = ["peek", "card", "expanded"];
  const i = order.indexOf(current);
  return order.slice(i + 1).find((d) => allowed.includes(d)) ?? current;
}
