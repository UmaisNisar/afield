import { describe, expect, it } from "vitest";
import type { Candidate } from "@/lib/contracts";
import { haversineM, walkMinutes } from "@/lib/geo/distance";
import { makeCandidate } from "./__fixtures__/make";
import { clusterTitle, clusterWhen, findCluster, majorityName, remainingClusterName, type ClusterMember } from "./cluster";

// Saturday 5 Dec 2026, Toronto is UTC−5. "Today" runs 08:00 → Sunday 05:00.
const NOW = new Date("2026-12-05T13:00:00Z");
const TODAY_END = Date.parse("2026-12-06T10:00:00Z");
const WEEK_END = Date.parse("2026-12-12T10:00:00Z");
const BASE = { lat: 43.65, lng: -79.38 };
const M_PER_DEG = (Math.PI * 6_371_008.8) / 180;

/** A point `north` metres north and `east` metres east of BASE. */
const at = (north: number, east = 0) => ({
  lat: BASE.lat + north / M_PER_DEG,
  lng: BASE.lng + east / (M_PER_DEG * Math.cos((BASE.lat * Math.PI) / 180)),
});

/** Toronto wall time on 5 Dec (hours may exceed 24 for the next day) as ISO. */
const sat = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 5, h + 5, m)).toISOString();

function ev(o: { venue?: string | null; north?: number; east?: number; from?: number; to?: number; score?: number } & Partial<Candidate>): ClusterMember {
  const { north = 0, east = 0, from = 14, to = 17, score = 1, ...rest } = o;
  const slot = { start: sat(from), end: sat(to), allDay: false };
  const candidate = makeCandidate({ ...at(north, east), slots: [slot], neighbourhood: "Kensington-Chinatown", ...rest });
  return { candidate, slot: rest.slots?.[0] ?? slot, score };
}

const today = { now: NOW, windowEnd: TODAY_END };
const ids = (c: ReturnType<typeof findCluster>) => (c ? c.members.map((m) => m.candidate.id).sort() : null);

describe("findCluster: space", () => {
  it("eps is 500 m: a venue 499 m away joins, 501 m away does not", () => {
    for (const [d, joins] of [[499, true], [501, false]] as const) {
      const a = ev({ venue: "A" });
      const b = ev({ venue: "A" });
      const c = ev({ venue: "B", north: d });
      expect(Math.abs(haversineM(a.candidate, c.candidate) - d)).toBeLessThan(0.5);
      const found = findCluster([a, b, c], today);
      expect(found !== null, `${d} m`).toBe(joins);
    }
  });

  it("needs minPts = 3 events", () => {
    const two = [ev({ venue: "A" }), ev({ venue: "B", north: 300 })];
    expect(findCluster(two, today)).toBeNull();
    expect(findCluster([...two, ev({ venue: "C", north: 150, east: 150 })], today)?.members).toHaveLength(3);
  });

  it("caps at 5 events, by score, and reports the longest walk between any two", () => {
    const items = [0, 1, 2, 3, 4, 5, 6].map((i) => ev({ venue: `V${i}`, north: i * 160, score: 10 - i }));
    const found = findCluster(items, today)!;
    expect(found.members.map((m) => m.score)).toEqual([10, 9, 8, 7, 6]);
    expect(found.score).toBe(40);
    const pts = found.members.map((m) => m.candidate);
    expect(found.walkMinutes).toBe(walkMinutes(pts[0]!, pts[4]!));
  });

  it("chooses the cluster with the highest summed score", () => {
    const weak = [0, 1, 2].map((i) => ev({ venue: `W${i}`, north: i * 200, score: 1 }));
    const strong = [0, 1, 2].map((i) => ev({ venue: `S${i}`, north: 5000 + i * 200, score: 2 }));
    expect(ids(findCluster([...weak, ...strong], today))).toEqual(strong.map((m) => m.candidate.id).sort());
  });
});

describe("findCluster: venues", () => {
  it("one building is not an afternoon out: three programs at one branch → none", () => {
    const branch = [0, 1, 2].map(() => ev({ venue: "Weston Library", sources: ["tpl-events"] }));
    expect(findCluster(branch, today)).toBeNull();
  });

  it("two names for one place (within 150 m) count as one venue", () => {
    const items = [ev({ venue: "Weston Library" }), ev({ venue: "Weston - Closed Library" }), ev({ venue: "Weston Library", north: 100 })];
    expect(findCluster(items, today)).toBeNull();
    const two = [...items.slice(0, 2), ev({ venue: "Weston Park", north: 300 })];
    expect(findCluster(two, today)?.members).toHaveLength(3);
  });

  it("keeps at most 2 events per venue, and library programs at most half", () => {
    const items = [
      ...[0, 1, 2, 3].map((i) => ev({ venue: "Branch", sources: ["tpl-events"], score: 5 - i * 0.1 })),
      ...[0, 1, 2].map((i) => ev({ venue: `City ${i}`, north: 200 + i * 160, score: 1 })),
      ev({ venue: "Other branch", north: 250, east: 250, sources: ["tpl-events"], score: 4 }),
    ];
    const found = findCluster(items, today)!;
    const venues = found.members.map((m) => m.candidate.venue);
    expect(venues.filter((v) => v === "Branch")).toHaveLength(2);
    expect(found.members.filter((m) => m.candidate.sources.includes("tpl-events"))).toHaveLength(2);
    expect(found.members).toHaveLength(5);
    expect(found.pool).toEqual({ categories: 1, sources: 2 });
    // Two programs at a branch plus one thing nearby is mostly the branch: not a cluster.
    const branchPlusOne = [...items.slice(0, 2), ev({ venue: "Park", north: 300 })];
    expect(findCluster(branchPlusOne, today)).toBeNull();
  });

  it("an unnamed venue never counts toward the two venues", () => {
    const items = [ev({ venue: "A" }), ev({ venue: "A" }), ev({ venue: null, north: 300 })];
    expect(findCluster(items, today)).toBeNull();
  });
});

describe("findCluster: time", () => {
  it("events at one spot at 10 am, 3 pm and 9 pm don't overlap: none", () => {
    const apart = [10, 15, 21].map((h, i) => ev({ venue: `V${i}`, north: i * 200, from: h, to: h + 2 }));
    expect(findCluster(apart, today)).toBeNull();
  });

  it("needs a shared window of 2 h: 1 h 59 min is not enough", () => {
    const short = [ev({ venue: "A", from: 14, to: 17 }), ev({ venue: "B", north: 200, from: 14, to: 17 }), ev({ venue: "C", north: 400, slots: [{ start: sat(15, 1), end: sat(17), allDay: false }] })];
    expect(findCluster(short, today)).toBeNull();
    const enough = [...short.slice(0, 2), ev({ venue: "C", north: 400, from: 15, to: 17 })];
    const found = findCluster(enough, today)!;
    expect(found.window).toEqual({ start: sat(15), end: sat(17) });
  });

  it("a slot with no stated end is left out (no assumed 3 h)", () => {
    const two = [ev({ venue: "A" }), ev({ venue: "B", north: 200 })];
    const noEnd = ev({ venue: "C", north: 400, slots: [{ start: sat(14), end: null, allDay: false }] });
    expect(findCluster([...two, noEnd], today)).toBeNull();
    const stated = ev({ venue: "C", north: 400, slots: [{ start: sat(14), end: sat(17), allDay: false }] });
    expect(findCluster([...two, stated], today)).not.toBeNull();
  });

  it("all-day slots and multi-day spans have no stated hours: left out", () => {
    const two = [ev({ venue: "A" }), ev({ venue: "B", north: 200 })];
    const allDay = ev({ venue: "C", north: 400, slots: [{ start: sat(0), end: null, allDay: true }] });
    const span = ev({ venue: "C", north: 400, slots: [{ start: sat(10), end: sat(10 + 24 * 30), allDay: false }] });
    expect(findCluster([...two, allDay], today)).toBeNull();
    expect(findCluster([...two, span], today)).toBeNull();
  });

  it("counts an event on now from now, not from its start", () => {
    // Started 07:00, ends 10:00: from now (08:00) only 2 h are left, and that is enough…
    const early = [0, 1, 2].map((i) => ev({ venue: `V${i}`, north: i * 200, from: 7, to: 10 }));
    expect(findCluster(early, today)?.window).toEqual({ start: NOW.toISOString(), end: sat(10) });
    // …but at 08:30 it is 1 h 30 min.
    expect(findCluster(early, { now: new Date(Date.parse(sat(8, 30))), windowEnd: TODAY_END })).toBeNull();
  });

  it("week: the shared window stays inside one going-out day (05:00 boundary, not midnight)", () => {
    const across5 = [0, 1, 2].map((i) => ev({ venue: `V${i}`, north: i * 200, from: 28, to: 30 })); // Sun 04:00–06:00
    expect(findCluster(across5, { now: NOW, windowEnd: WEEK_END })).toBeNull();
    const lateNight = [0, 1, 2].map((i) => ev({ venue: `V${i}`, north: i * 200, from: 23, to: 26 })); // Sat 23:00–Sun 02:00
    const found = findCluster(lateNight, { now: NOW, windowEnd: WEEK_END })!;
    expect(found.dayIndex).toBe(0);
    expect(clusterWhen(found)).toBe("tonight");
    const tuesday = [0, 1, 2].map((i) => ev({ venue: `V${i}`, north: i * 200, from: 24 * 3 + 13, to: 24 * 3 + 16 }));
    const tue = findCluster(tuesday, { now: NOW, windowEnd: WEEK_END })!;
    expect(tue.dayIndex).toBe(3);
    expect(clusterWhen(tue)).toBe("Tuesday afternoon");
    // Today's window ends at 05:00: Tuesday is outside it.
    expect(findCluster(tuesday, today)).toBeNull();
  });
});

describe("findCluster: quality, naming, determinism", () => {
  it("leaves out events below quality 0.5", () => {
    const two = [ev({ venue: "A" }), ev({ venue: "B", north: 200 })];
    expect(findCluster([...two, ev({ venue: "C", north: 400, quality: 0.49 })], today)).toBeNull();
    expect(findCluster([...two, ev({ venue: "C", north: 400, quality: 0.5 })], today)).not.toBeNull();
  });

  it("is named by a strict majority neighbourhood; a plurality or none → no cluster", () => {
    const named = (hoods: Array<string | null>) =>
      findCluster(hoods.map((h, i) => ev({ venue: `V${i}`, north: i * 200, neighbourhood: h })), today)?.neighbourhood ?? null;
    expect(named(["Annex", "Yorkville", "Yorkville"])).toBe("Yorkville");
    expect(named(["Yorkville", "Annex", null])).toBeNull(); // 1 of 3
    expect(named(["A", "A", "B", "B"])).toBeNull(); // half is not a majority
    expect(named(["A", "B", "C", "A", "A"])).toBe("A");
    expect(named([null, null, null])).toBeNull();
    expect(majorityName(["b", "a", "b", "a"])).toBeNull();
  });

  it("a cluster without a majority name loses to a smaller one that has it", () => {
    // Stronger, but spread over three neighbourhoods; weaker, all in one.
    const spread = ["P", "Q", "R"].map((h, i) => ev({ venue: `S${i}`, north: i * 200, neighbourhood: h, score: 5 }));
    const one = [0, 1, 2].map((i) => ev({ venue: `O${i}`, north: 5000 + i * 200, neighbourhood: "Annex", score: 1 }));
    expect(findCluster([...spread, ...one], today)?.neighbourhood).toBe("Annex");
  });

  it("same input in any order → same cluster; equal sums break by ids", () => {
    const a = [0, 1, 2].map((i) => ev({ venue: `A${i}`, north: i * 200, id: `a${i}` }));
    const b = [0, 1, 2].map((i) => ev({ venue: `B${i}`, north: 5000 + i * 200, id: `b${i}` }));
    const items = [...b, ...a];
    const first = findCluster(items, today);
    expect(ids(first)).toEqual(["a0", "a1", "a2"]);
    expect(findCluster([...items].reverse(), today)).toEqual(first);
  });
});

describe("wording", () => {
  const win = (start: string) => ({ start, end: start });
  it("phrases the day and part", () => {
    expect(clusterWhen({ dayIndex: 0, part: "afternoon", window: win(sat(14)) })).toBe("this afternoon");
    expect(clusterWhen({ dayIndex: 0, part: "day", window: win(sat(10)) })).toBe("this morning");
    expect(clusterWhen({ dayIndex: 1, part: "evening", window: win(sat(24 + 19)) })).toBe("tomorrow evening");
    expect(clusterWhen({ dayIndex: 2, part: "evening", window: win(sat(48 + 25)) })).toBe("Monday evening"); // Tue 01:00
    expect(clusterTitle("afternoon")).toBe("Make an afternoon of it");
    expect(clusterTitle("evening")).toBe("Make an evening of it");
    expect(clusterTitle("day")).toBe("Make a day of it");
  });

  it("an evening window (from 17:00) is 'evening', a morning one 'day'", () => {
    const at17 = [0, 1, 2].map((i) => ev({ venue: `V${i}`, north: i * 200, from: 17, to: 20 }));
    expect(findCluster(at17, today)?.part).toBe("evening");
    const at10 = [0, 1, 2].map((i) => ev({ venue: `V${i}`, north: i * 200, from: 10, to: 12 }));
    expect(findCluster(at10, today)?.part).toBe("day");
  });
});

describe("remainingClusterName (rows dismissed this session)", () => {
  const c = (venue: string | null, north: number, o: Partial<Candidate> = {}) => ev({ venue, north, ...o }).candidate;
  it("keeps a cluster that still has 3 events at 2 venues and a majority name", () => {
    expect(remainingClusterName([c("A", 0), c("A", 0), c("B", 300)])).toBe("Kensington-Chinatown");
  });
  it("drops below 3 events, to one venue (names within 150 m are one), over half library, or no majority", () => {
    expect(remainingClusterName([c("A", 0), c("B", 300)])).toBeNull();
    expect(remainingClusterName([c("Image Centre", 0), c("Image Centre", 0), c("Image Centre - Gallery 2", 50)])).toBeNull();
    const tpl = { sources: ["tpl-events" as const] };
    expect(remainingClusterName([c("Branch", 0, tpl), c("Branch", 0, tpl), c("Park", 300)])).toBeNull();
    expect(remainingClusterName([c("A", 0, { neighbourhood: "P" }), c("B", 300, { neighbourhood: "Q" }), c("C", 600)])).toBeNull();
  });
});
