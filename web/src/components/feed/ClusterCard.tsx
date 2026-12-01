"use client";

import { ConfidenceText } from "@/components/ConfidenceText";
import { walkMinutes } from "@/lib/geo/distance";
import type { ClusterSummary, FeedItem } from "@/lib/ranking/types";
import { RowItem } from "./EventCards";
import styles from "./ClusterCard.module.css";

/*
 * "Make an afternoon of it" (DESIGN_SYSTEM §6, M5 plan D6): one of the few cards with a container.
 * The neighbourhood in serif plus when, a static mini map of numbered dots at the events' real
 * relative positions (no tiles, no streets: a paper field and a hairline frame), the events as
 * the shared rows (save heart, long-press "Not for me"), and the estimated walk between them.
 * The map is decoration for sighted users; the numbered list carries the content.
 */

/* Projection box (units, not pixels). The map renders from 241 px wide (measured on a 320 px phone)
   up to the 560 px column, so one unit is ≥ 0.75 px. Numbers are HTML on top of the field, at 12 px
   whatever the scale (DESIGN_SYSTEM: nothing under 12 px); SVG text would shrink with the box. */
const MAP_W = 320;
const MAP_H = 128;
/** Keeps a pill ("1·2·3", ≤ 40 px) inside the frame at the smallest scale. */
const PAD = 28;
/** Dots closer than this (≈ a 22 px dot plus a gap at the smallest scale) share one pill. */
const MERGE = 32;
/** The box shows at least this much ground, so three dots 80 m apart don't read as far apart. */
const MIN_SPAN_M = 600;
const M_PER_DEG = 111_195;

interface Dot {
  x: number;
  y: number;
  label: string;
}

/**
 * Equirectangular projection of the points into the fixed box, uniform scale (north up), centred.
 * Events whose dots would touch (the same venue, or a few dozen metres apart) share one dot
 * labelled with both numbers, so no number is ever hidden under another.
 */
export function projectDots(points: ReadonlyArray<{ lat: number; lng: number }>): Dot[] {
  if (points.length === 0) return [];
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  const xs = points.map((p) => p.lng * kx);
  const ys = points.map((p) => p.lat * M_PER_DEG);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const innerW = MAP_W - 2 * PAD;
  const innerH = MAP_H - 2 * PAD;
  const scale = Math.min(innerW / Math.max(maxX - minX, MIN_SPAN_M), innerH / Math.max(maxY - minY, (MIN_SPAN_M * innerH) / innerW));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const dots: Array<Dot & { n: number[] }> = [];
  points.forEach((_, i) => {
    const x = MAP_W / 2 + (xs[i]! - cx) * scale;
    const y = MAP_H / 2 - (ys[i]! - cy) * scale;
    const same = dots.find((d) => Math.hypot(d.x - x, d.y - y) < MERGE);
    if (same) same.n.push(i + 1);
    else dots.push({ x, y, n: [i + 1], label: "" });
  });
  return dots.map((d) => ({ x: d.x, y: d.y, label: d.n.join("·") }));
}

function MiniMap({ items }: { items: readonly FeedItem[] }) {
  const dots = projectDots(items.map((i) => i.candidate));
  return (
    <div className={styles.map} aria-hidden="true" data-testid="cluster-map">
      {/* The static field: plain paper and a hairline frame. No tiles, no streets. */}
      <svg className={styles.field} viewBox={`0 0 ${MAP_W} ${MAP_H}`} focusable="false">
        <rect className={styles.frame} x="0.5" y="0.5" width={MAP_W - 1} height={MAP_H - 1} rx="12" vectorEffect="non-scaling-stroke" />
      </svg>
      {dots.map((d) => (
        <span
          key={d.label}
          className={styles.dot}
          data-dot=""
          style={{ left: `${((d.x / MAP_W) * 100).toFixed(2)}%`, top: `${((d.y / MAP_H) * 100).toFixed(2)}%` }}
        >
          {d.label}
        </span>
      ))}
    </div>
  );
}

function longestWalk(items: readonly FeedItem[]): number {
  let longest = 1;
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) longest = Math.max(longest, walkMinutes(items[a]!.candidate, items[b]!.candidate));
  }
  return longest;
}

export function ClusterCard({ cluster, items, ranked }: { cluster: ClusterSummary; items: readonly FeedItem[]; ranked: number }) {
  // Rows dismissed this session leave in place, as in every block; the count and the walk then
  // describe what is still shown, never the cluster as ranked.
  const walk = items.length === ranked ? cluster.walkMinutes : longestWalk(items);
  return (
    <article className={styles.card} data-testid="cluster-card">
      <h3 className={styles.heading}>
        <span className={styles.place}>{cluster.neighbourhood}</span> <span className={styles.when}>{cluster.when}</span>
      </h3>
      <MiniMap items={items} />
      <ol className={styles.list}>
        {items.map((item, i) => (
          <li key={item.candidate.id} className={styles.entry} data-cluster-row="">
            <span className={styles.num} aria-hidden="true">
              {i + 1}
            </span>
            <RowItem item={item} />
          </li>
        ))}
      </ol>
      <p className={styles.foot} data-testid="cluster-footer">
        {items.length} things · all within <ConfidenceText state="estimated">{walk} min walk</ConfidenceText> of each other
      </p>
    </article>
  );
}
