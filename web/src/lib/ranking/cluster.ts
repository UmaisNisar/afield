import type { Candidate, Slot } from "@/lib/contracts";
import { haversineM, isValidLatLng, walkMinutes } from "@/lib/geo/distance";
import { nextDayBoundary } from "@/lib/time/horizon";
import { torontoParts } from "@/lib/time/toronto";
import { rankingConfig } from "./config";

/**
 * Neighbourhood cluster detection for "Make an afternoon of it" (MAP_AND_LOCATION §6, M5 plan D6).
 * Pure: no DOM, no network, no clock beyond `now`. Distances are between events; no user
 * location is involved.
 *
 * 1. Events with quality ≥ 0.5 whose slot has stated hours: a stated end (no assumed +3 h), not
 *    all-day, ≤ 12 h long.
 * 2. DBSCAN over all of them (eps 500 m haversine, minPts 3 counting the point itself): groups.
 * 3. Per group and per going-out day (05:00 → 05:00, clipped to [now, window end)), sweep the
 *    window start t over the members' clipped starts: the events on for all of [t, t + 2 h] are
 *    the "active" set. DBSCAN again over the active set only, so what is kept is both on at the
 *    same time and still density-connected (a time subset of a group can fall apart in space).
 * 4. From each such sub-cluster, best first: ≤ 5 events, each within eps of one already chosen,
 *    ≤ 2 per venue (names within 150 m are one venue), one per duplicate group, ≥ 2 named venues,
 *    library programs at most half, and a neighbourhood more than half of them are in.
 * 5. Best = highest summed score; ties by the sorted id list. No qualifying cluster → null: the
 *    block doesn't render (never invent activity).
 */

const C = rankingConfig.slate.cluster;
const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const M_PER_DEG_LAT = 111_195;

export interface ClusterMember {
  candidate: Candidate;
  /** The placement's slot (the next one in the window). */
  slot: Slot;
  score: number;
}

export type DayPart = "day" | "afternoon" | "evening";

export interface FoundCluster<T extends ClusterMember> {
  /** 3–5 events, best score first. */
  members: T[];
  /** Majority Candidate.neighbourhood (ties alphabetical). */
  neighbourhood: string;
  /** The longest estimated walk between any two of the events (walkMinutes, an estimate). */
  walkMinutes: number;
  /** The window all members share (≥ 2 h), clipped to their going-out day. ISO instants. */
  window: { start: string; end: string };
  /** 0 = the going-out day `now` falls in, 1 = the next, … */
  dayIndex: number;
  part: DayPart;
  /** Σ member scores. */
  score: number;
  /** What the winning sub-cluster offered (for the slate's cap checks). */
  pool: { categories: number; sources: number };
}

export interface ClusterContext {
  now: Date;
  /** Exclusive end of the horizon window (ms). */
  windowEnd: number;
}

interface Point<T> {
  item: T;
  id: string;
  lat: number;
  lng: number;
  start: number;
  end: number;
}

/** Eps-neighbours of every point (excluding itself), via a grid of cells at least eps wide. */
function neighbours<T>(points: readonly Point<T>[], eps: number): number[][] {
  const out: number[][] = points.map(() => []);
  if (points.length === 0) return out;
  const maxAbsLat = Math.min(89, Math.max(...points.map((p) => Math.abs(p.lat))));
  // 1 % wider than eps: a haversine distance ≤ eps never spans more than one cell per axis.
  const cellLat = (eps * 1.01) / M_PER_DEG_LAT;
  const cellLng = (eps * 1.01) / (M_PER_DEG_LAT * Math.cos((maxAbsLat * Math.PI) / 180));
  const grid = new Map<string, number[]>();
  const cellOf = (p: Point<T>) => [Math.floor(p.lat / cellLat), Math.floor(p.lng / cellLng)] as const;
  points.forEach((p, i) => {
    const [y, x] = cellOf(p);
    const key = `${y}:${x}`;
    const cell = grid.get(key);
    if (cell) cell.push(i);
    else grid.set(key, [i]);
  });
  points.forEach((p, i) => {
    const [y, x] = cellOf(p);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const j of grid.get(`${y + dy}:${x + dx}`) ?? []) {
          if (j <= i) continue;
          const q = points[j]!;
          if (haversineM(p, q) <= eps) {
            out[i]!.push(j);
            out[j]!.push(i);
          }
        }
      }
    }
  });
  return out;
}

/** DBSCAN over the points marked active, in index order (deterministic). Returns clusters of indices. */
function dbscan(nbrs: readonly number[][], active: Uint8Array, minPts: number): number[][] {
  const UNSEEN = -1;
  const NOISE = -2;
  const label = new Int32Array(nbrs.length).fill(UNSEEN);
  const clusters: number[][] = [];
  const activeNbrs = (i: number) => nbrs[i]!.filter((j) => active[j]);
  for (let i = 0; i < nbrs.length; i++) {
    if (!active[i] || label[i] !== UNSEEN) continue;
    const seeds = activeNbrs(i);
    if (seeds.length + 1 < minPts) {
      label[i] = NOISE;
      continue;
    }
    const id = clusters.length;
    const members = [i];
    clusters.push(members);
    label[i] = id;
    const queue = [...seeds];
    while (queue.length > 0) {
      const j = queue.pop()!;
      if (label[j] === NOISE) {
        label[j] = id; // a border point
        members.push(j);
        continue;
      }
      if (label[j] !== UNSEEN) continue;
      label[j] = id;
      members.push(j);
      const more = activeNbrs(j);
      if (more.length + 1 >= minPts) queue.push(...more);
    }
  }
  return clusters;
}

/** Going-out days covering [from, to): the first starts at `from`, the rest at 05:00. */
function goingOutDays(from: number, to: number): Array<[number, number]> {
  const days: Array<[number, number]> = [];
  let s = from;
  while (s < to) {
    const e = Math.min(nextDayBoundary(new Date(s)).getTime(), to);
    days.push([s, e]);
    s = e;
  }
  return days;
}

/**
 * The neighbourhood more than half of the events are in (plan D6: "majority"), else null. A
 * plurality is not enough: "Yonge-Bay Corridor" over events spread across three neighbourhoods
 * would name a place most of them aren't in. (A strict majority can't tie.)
 */
export function majorityName(names: ReadonlyArray<string | null>): string | null {
  const counts = new Map<string, number>();
  for (const n of names) if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
  for (const [name, n] of counts) if (n * 2 > names.length) return name;
  return null;
}

const byScore = <T>(a: Point<T> & { score: number }, b: Point<T> & { score: number }) => b.score - a.score || (a.id < b.id ? -1 : 1);

interface Place {
  names: Set<string>;
  lat: number;
  lng: number;
  count: number;
}

/** The venue a point belongs to: same name, or within samePlaceM of a venue already counted. */
function placeOf<T extends ClusterMember>(places: readonly Place[], p: Point<T>): Place | undefined {
  const venue = p.item.candidate.venue;
  return places.find((v) => (venue !== null && v.names.has(venue)) || haversineM(v, p) <= C.samePlaceM);
}

/** Named venues among the events, names within samePlaceM counting as one (the same rule as pick). */
export function namedVenueCount(events: ReadonlyArray<{ venue: string | null; lat: number; lng: number }>): number {
  const places: Array<{ names: Set<string>; lat: number; lng: number }> = [];
  for (const e of events) {
    const place = places.find((v) => (e.venue !== null && v.names.has(e.venue)) || haversineM(v, e) <= C.samePlaceM);
    if (place) {
      if (e.venue !== null) place.names.add(e.venue);
    } else {
      places.push({ names: new Set(e.venue === null ? [] : [e.venue]), lat: e.lat, lng: e.lng });
    }
  }
  return places.filter((v) => v.names.size > 0).length;
}

const LIBRARY = rankingConfig.slate.library.source;
const isLibrary = (p: Point<ClusterMember>) => p.item.candidate.sources.includes(LIBRARY);
/** Most library programs a cluster of n may hold: ⌊share·n⌋. */
export const libraryLimit = (n: number) => Math.floor(C.libraryShare * n + 1e-9);

/**
 * Greedy pick from one sub-cluster: start from each member in score order until one works; add
 * the best remaining member within eps of a chosen one, under the venue cap, one per duplicate
 * group, and ≤ libraryLimit(maxEvents) library programs. Valid = ≥ minPts events at ≥ minVenues
 * venues (an unnamed venue never counts toward that), library programs ≤ libraryLimit(size).
 */
function pick<T extends ClusterMember>(members: Array<Point<T> & { score: number }>): Array<Point<T> & { score: number }> | null {
  const sorted = [...members].sort(byScore);
  for (let seed = 0; seed < sorted.length; seed++) {
    const chosen: Array<Point<T> & { score: number }> = [];
    const places: Place[] = [];
    const groups = new Set<string>();
    let library = 0;
    const fits = (p: Point<T>) => {
      const c = p.item.candidate;
      if ((placeOf(places, p)?.count ?? 0) >= C.venueCap) return false;
      if (c.duplicateGroup !== null && groups.has(c.duplicateGroup)) return false;
      return !(isLibrary(p) && library >= libraryLimit(C.maxEvents));
    };
    const add = (p: Point<T> & { score: number }) => {
      const c = p.item.candidate;
      chosen.push(p);
      const place = placeOf(places, p);
      if (place) {
        place.count += 1;
        if (c.venue !== null) place.names.add(c.venue);
      } else {
        places.push({ names: new Set(c.venue === null ? [] : [c.venue]), lat: p.lat, lng: p.lng, count: 1 });
      }
      if (c.duplicateGroup !== null) groups.add(c.duplicateGroup);
      if (isLibrary(p)) library += 1;
    };
    add(sorted[seed]!);
    while (chosen.length < C.maxEvents) {
      const next = sorted.find((p) => !chosen.includes(p) && fits(p) && chosen.some((q) => haversineM(p, q) <= C.epsM));
      if (!next) break;
      add(next);
    }
    const named = places.filter((v) => v.names.size > 0).length;
    if (chosen.length >= C.minPts && named >= C.minVenues && library <= libraryLimit(chosen.length)) return chosen;
  }
  return null;
}

function dayPart(startMs: number): DayPart {
  const h = torontoParts(new Date(startMs)).hour;
  if (h >= C.eveningFromHour || h < 5) return "evening";
  return h >= C.afternoonFromHour ? "afternoon" : "day";
}

/**
 * The best neighbourhood cluster among `items` (the horizon's eligible, still-unplaced events with
 * their next slot and score), or null. Same input, same output: grouping runs in id order and
 * ties break by ids.
 */
export function findCluster<T extends ClusterMember>(items: readonly T[], ctx: ClusterContext): FoundCluster<T> | null {
  const nowMs = ctx.now.getTime();
  const minOverlap = C.minOverlapMin * MIN_MS;
  const seen = new Set<string>();
  const points: Array<Point<T> & { score: number }> = [];
  for (const item of items) {
    const c = item.candidate;
    // No stated end: "on together for 2 h" would rest on the read model's assumed +3 h (hard rule 1).
    if (seen.has(c.id) || c.quality < C.minQuality || item.slot.allDay || item.slot.end === null || !isValidLatLng(c)) continue;
    const start = Date.parse(item.slot.start);
    const end = Date.parse(item.slot.end);
    if (!(end > start) || end - start > C.maxSlotHours * HOUR_MS) continue;
    seen.add(c.id);
    points.push({ item, id: c.id, lat: c.lat, lng: c.lng, start, end, score: item.score });
  }
  points.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const nbrs = neighbours(points, C.epsM);
  const all = new Uint8Array(points.length).fill(1);
  const groups = dbscan(nbrs, all, C.minPts);
  if (groups.length === 0) return null;

  const days = goingOutDays(nowMs, ctx.windowEnd);
  type Best = { chosen: Array<Point<T> & { score: number }>; sum: number; key: string; day: number; s: number; e: number; name: string; pool: FoundCluster<T>["pool"] };
  let best: Best | null = null;
  const tried = new Set<string>();
  const active = new Uint8Array(points.length);

  for (const group of groups) {
    days.forEach(([dayStart, dayEnd], dayIndex) => {
      // Each member's slot clipped to the day; only those with ≥ 2 h inside it can take part.
      const clipped = group
        .map((i) => ({ i, s: Math.max(points[i]!.start, dayStart), e: Math.min(points[i]!.end, dayEnd) }))
        .filter((x) => x.e - x.s >= minOverlap);
      if (clipped.length < C.minPts) return;
      const starts = [...new Set(clipped.map((x) => x.s))].sort((a, b) => a - b);
      for (const t of starts) {
        const on = clipped.filter((x) => x.s <= t && x.e >= t + minOverlap);
        if (on.length < C.minPts) continue;
        const key = `${dayIndex}|${on.map((x) => x.i).sort((a, b) => a - b).join(",")}`;
        if (tried.has(key)) continue;
        tried.add(key);
        active.fill(0);
        for (const x of on) active[x.i] = 1;
        const span = new Map(on.map((x) => [x.i, x]));
        for (const sub of dbscan(nbrs, active, C.minPts)) {
          const subPoints = sub.map((i) => points[i]!);
          const chosen = pick(subPoints);
          if (!chosen) continue;
          const name = majorityName(chosen.map((p) => p.item.candidate.neighbourhood));
          if (name === null) continue;
          const sum = chosen.reduce((acc, p) => acc + p.score, 0);
          const ckey = chosen.map((p) => p.id).sort().join("|");
          if (best && (sum < best.sum || (sum === best.sum && ckey >= best.key))) continue;
          const idx = chosen.map((p) => points.indexOf(p));
          const s = Math.max(...idx.map((i) => span.get(i)!.s));
          const e = Math.min(...idx.map((i) => span.get(i)!.e));
          const pool = {
            categories: new Set(subPoints.map((p) => p.item.candidate.category)).size,
            sources: new Set(subPoints.flatMap((p) => p.item.candidate.sources)).size,
          };
          best = { chosen, sum, key: ckey, day: dayIndex, s, e, name, pool };
        }
      }
    });
  }
  if (!best) return null;
  const found: Best = best;

  let walk = 1;
  for (let a = 0; a < found.chosen.length; a++) {
    for (let b = a + 1; b < found.chosen.length; b++) walk = Math.max(walk, walkMinutes(found.chosen[a]!, found.chosen[b]!));
  }
  return {
    members: found.chosen.map((p) => p.item),
    neighbourhood: found.name,
    walkMinutes: walk,
    window: { start: new Date(found.s).toISOString(), end: new Date(found.e).toISOString() },
    dayIndex: found.day,
    part: dayPart(found.s),
    score: found.sum,
    pool: found.pool,
  };
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** "this afternoon", "tonight", "tomorrow evening", "Saturday afternoon". */
export function clusterWhen(cluster: Pick<FoundCluster<ClusterMember>, "dayIndex" | "part" | "window">): string {
  const part = cluster.part === "day" ? "morning" : cluster.part;
  if (cluster.dayIndex === 0) return cluster.part === "evening" ? "tonight" : `this ${part}`;
  if (cluster.dayIndex === 1) return `tomorrow ${part}`;
  // The going-out day's weekday: 01:00 Sunday is still Saturday night.
  const p = torontoParts(new Date(cluster.window.start));
  const weekday = p.hour < 5 ? (p.weekday + 6) % 7 : p.weekday;
  return `${WEEKDAY_NAMES[weekday]} ${part}`;
}

/** The block title: "Make an afternoon of it", "Make an evening of it", or "Make a day of it" (a morning start). */
export function clusterTitle(part: DayPart): string {
  return part === "day" ? "Make a day of it" : `Make an ${part} of it`;
}

/**
 * Does what is left of a cluster (after rows are dismissed this session) still qualify? Returns
 * its name, or null: fewer than minPts events, fewer than two venues, library programs over half,
 * or no neighbourhood holding a majority. Its events still share the ranked window (a subset does).
 */
export function remainingClusterName(events: readonly Candidate[]): string | null {
  if (events.length < C.minPts || namedVenueCount(events) < C.minVenues) return null;
  if (events.filter((c) => c.sources.includes(LIBRARY)).length > libraryLimit(events.length)) return null;
  return majorityName(events.map((c) => c.neighbourhood));
}
