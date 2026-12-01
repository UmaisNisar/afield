import { describe, expect, it } from "vitest";
import type { EventDetail, SearchResult } from "@/lib/contracts";
import { makeCandidate, weekInput, weekReal } from "@/lib/ranking/__fixtures__/make";
import { rankList } from "@/lib/ranking";
import type { FeedItem } from "@/lib/ranking/types";
import { fromDetail, fromFeedItem, fromSearchResult, isEventDetail, type MapEvent } from "./events";
import { FEATURED_COUNT, buildMarkers, groupByLocation, locationKey } from "./geojson";
import { EMPTY_SESSION, MAX_CAROUSEL, parseMapSession, serialiseMapSession } from "./session";
import { clampVisible, nextDetentUp, snapDetent, type DetentHeights } from "./sheet";
import { boundsOf, inBounds, inViewport, isBounds } from "./viewport";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function item(overrides: Parameters<typeof makeCandidate>[0] = {}): FeedItem {
  const candidate = makeCandidate(overrides);
  return { candidate, slot: candidate.slots[0]!, score: 1, bucket: "quality", explanation: null };
}

function event(overrides: Parameters<typeof makeCandidate>[0] = {}): MapEvent {
  return fromFeedItem(item(overrides)) as MapEvent;
}

describe("events", () => {
  it("keeps only events with real coordinates (nothing placed at a guessed position)", () => {
    expect(fromFeedItem(item({ lat: 43.66, lng: -79.4 }))).toMatchObject({ lat: 43.66, lng: -79.4 });
    expect(fromFeedItem(item({ lat: Number.NaN, lng: -79.4 }))).toBeNull();
    const result = { id: "r", slug: "r", title: "R", category: "family", kind: "single", venue: null, neighbourhood: null,
      next: { start: "2026-12-05T00:00:00Z", end: null, allDay: false }, price: { status: "free", min: null, max: null, currency: null },
      lat: null, lng: null, sources: [] } satisfies SearchResult;
    expect(fromSearchResult(result)).toBeNull();
    expect(fromSearchResult({ ...result, lat: 43.7, lng: -79.4 })).toMatchObject({ id: "r", slot: result.next, image: null });
  });

  it("reads an event detail body defensively", () => {
    expect(isEventDetail(null)).toBe(false);
    expect(isEventDetail({ id: "x" })).toBe(false);
    const d = {
      id: ID(1), slug: "s", title: "T", category: "music-nightlife", slots: [], sources: [{ key: "tpl-events", name: "TPL", attribution: null, url: null }],
      price: { status: "unknown", min: null, max: null, currency: null }, lat: 43.65, lng: -79.38,
    } as unknown as EventDetail;
    expect(isEventDetail(d)).toBe(true);
    expect(fromDetail(d)).toMatchObject({ id: ID(1), slot: null, sources: ["tpl-events"] });
  });
});

describe("groupByLocation / buildMarkers", () => {
  it("stacks events at the same coordinates into one feature, best-ranked first", () => {
    const a = event({ lat: 43.6512345, lng: -79.3812345, category: "family" });
    const b = event({ lat: 43.6512349, lng: -79.3812341, category: "music-nightlife" }); // same venue, float noise
    const c = event({ lat: 43.7, lng: -79.4 });
    const groups = groupByLocation([a, b, c]);
    expect(groups.size).toBe(2);
    expect(groups.get(locationKey(a.lat, a.lng))?.events.map((e) => e.id)).toEqual([a.id, b.id]);

    const markers = buildMarkers([a, b, c]);
    expect(markers.features).toHaveLength(2);
    const stack = markers.features[0]!;
    expect(stack.properties).toEqual({ key: locationKey(a.lat, a.lng), category: "family", count: 2, featured: 1, rank: 0 });
    expect(stack.geometry.coordinates).toEqual([a.lng, a.lat]);
    expect(markers.features[1]!.properties.rank).toBe(2);
  });

  it("features only the top-ranked few, and none when told so", () => {
    const list = Array.from({ length: 6 }, (_, i) => event({ lat: 43.6 + i / 100, lng: -79.4 }));
    expect(buildMarkers(list).features.map((f) => f.properties.featured)).toEqual([1, 1, 1, 0, 0, 0]);
    expect(buildMarkers(list, 0).features.every((f) => f.properties.featured === 0)).toBe(true);
    expect(FEATURED_COUNT).toBe(3);
  });

  it("plots every placed candidate of the real week exactly once", () => {
    const ranked = rankList(weekInput());
    const events = ranked.map(fromFeedItem).filter((e): e is MapEvent => e !== null);
    const markers = buildMarkers(events);
    const total = markers.features.reduce((n, f) => n + f.properties.count, 0);
    expect(total).toBe(events.length);
    expect(events.length).toBeGreaterThan(100);
    expect(new Set(markers.features.map((f) => f.properties.key)).size).toBe(markers.features.length);
    // Libraries host many programmes: real stacks exist.
    expect(markers.features.some((f) => f.properties.count > 1)).toBe(true);
    expect(weekReal.candidates.length).toBeGreaterThanOrEqual(events.length);
  });
});

describe("viewport", () => {
  const box = { west: -79.5, south: 43.6, east: -79.3, north: 43.7 };

  it("filters by bounds inclusively and keeps rank order", () => {
    const pts = [
      { id: "a", lat: 43.65, lng: -79.4 },
      { id: "b", lat: 43.75, lng: -79.4 },
      { id: "c", lat: 43.6, lng: -79.3 },
    ];
    expect(inViewport(pts, box).map((p) => p.id)).toEqual(["a", "c"]);
    expect(inViewport(pts, null).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });

  it("handles a box across the antimeridian", () => {
    const wrap = { west: 170, south: -10, east: -170, north: 10 };
    expect(inBounds({ lat: 0, lng: 175 }, wrap)).toBe(true);
    expect(inBounds({ lat: 0, lng: -175 }, wrap)).toBe(true);
    expect(inBounds({ lat: 0, lng: 0 }, wrap)).toBe(false);
  });

  it("computes and validates bounds", () => {
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([{ lat: 43.6, lng: -79.5 }, { lat: 43.7, lng: -79.3 }])).toEqual(box);
    expect(isBounds(box)).toBe(true);
    expect(isBounds({ ...box, north: Number.NaN })).toBe(false);
    expect(isBounds(null)).toBe(false);
  });
});

describe("map session", () => {
  it("round-trips camera, selection, carousel and detent", () => {
    const session = { camera: { lat: 43.6532123, lng: -79.3832456, zoom: 13.456 }, selectedId: ID(1), carousel: [ID(1), ID(2)], detent: "card" as const };
    const parsed = parseMapSession(serialiseMapSession(session));
    expect(parsed).toEqual({ ...session, camera: { lat: 43.653212, lng: -79.383246, zoom: 13.46 } });
  });

  it("falls back field by field on anything malformed", () => {
    expect(parseMapSession(null)).toEqual(EMPTY_SESSION);
    expect(parseMapSession("{not json")).toEqual(EMPTY_SESSION);
    expect(parseMapSession("[]")).toEqual(EMPTY_SESSION);
    const parsed = parseMapSession(
      JSON.stringify({ camera: { lat: 400, lng: 0, zoom: 3 }, selectedId: "<script>", carousel: ["x", ID(3), ID(3)], detent: "huge" }),
    );
    expect(parsed).toEqual({ camera: null, selectedId: null, carousel: [ID(3)], detent: "peek" });
  });

  it("clamps zoom, caps the carousel, and never restores an empty Card detent", () => {
    const many = Array.from({ length: MAX_CAROUSEL + 5 }, (_, i) => ID(i));
    const parsed = parseMapSession(JSON.stringify({ camera: { lat: 43.6, lng: -79.4, zoom: 40 }, selectedId: null, carousel: many, detent: "card" }));
    expect(parsed.camera?.zoom).toBe(18);
    expect(parsed.carousel).toHaveLength(MAX_CAROUSEL);
    expect(parsed.detent).toBe("peek"); // no selection: Card has nothing to show
    expect(parseMapSession(JSON.stringify({ selectedId: ID(1), carousel: [], detent: "card" })).detent).toBe("peek");
    expect(parseMapSession(JSON.stringify({ detent: "expanded" })).detent).toBe("expanded");
  });
});

describe("sheet snapping", () => {
  const heights: DetentHeights = { peek: 178, card: 330, expanded: 740 };
  const all = ["peek", "card", "expanded"] as const;

  it("snaps to the nearest allowed detent at rest", () => {
    expect(snapDetent(200, 0, heights, all)).toBe("peek");
    expect(snapDetent(300, 0, heights, all)).toBe("card");
    expect(snapDetent(600, 0, heights, all)).toBe("expanded");
    expect(snapDetent(300, 0, heights, ["peek", "expanded"])).toBe("peek");
  });

  it("lets a fling carry it past the nearest detent", () => {
    expect(snapDetent(340, -1.5, heights, all)).toBe("expanded"); // fast upward
    expect(snapDetent(330, 1.5, heights, all)).toBe("peek"); // fast downward
  });

  it("clamps drags and steps up through allowed detents", () => {
    expect(clampVisible(1000, heights, all)).toBe(740);
    expect(clampVisible(10, heights, all)).toBe(178);
    expect(nextDetentUp("peek", all)).toBe("card");
    expect(nextDetentUp("peek", ["peek", "expanded"])).toBe("expanded");
    expect(nextDetentUp("expanded", all)).toBe("expanded");
  });
});
