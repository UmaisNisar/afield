import { describe, expect, it } from "vitest";
import type { Candidate, Category, SignalEvent } from "@/lib/contracts";
import { haversineM, walkMinutes, type LatLng } from "@/lib/geo/distance";
import { horizonWindow, effectiveEnd, nextDayBoundary } from "@/lib/time/horizon";
import { makeCandidate, scaledCandidates, weekInput, weekNow, weekReal } from "./__fixtures__/make";
import { rankingConfig } from "./config";
import { assertAdjacentGrounded, assertGrounded } from "./__fixtures__/grounding";
import { PERSONAS, replay } from "./__fixtures__/replay";
import { allocate } from "./bandit";
import { bucketFor } from "./profile";
import { surprise } from "./surprise";
import { matchesFilters } from "./filters";
import { composeFeed, dailySeed } from "./index";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";
import { libraryLimit, majorityName } from "./cluster";
import { capCount, composeFeedDetailed, type DetailedBlock, type DetailedFeed } from "./slate";
import { NO_FILTERS, type BlockKind, type FeedFilters, type RankingInput, type SignalSummary } from "./types";

const TPL = "tpl-events";
const CITY = "toronto-open-data-events";
const S = rankingConfig.slate;

const TARGET: Partial<Record<BlockKind, number>> = {
  "starting-soon": S.startingSoon.target,
  "free-nearby": S.freeNearby.target,
  theme: S.theme.target,
  library: S.library.target,
  "ending-soon": S.endingSoon.target,
  "plan-ahead": S.planAhead.target,
  wildcard: S.wildcard.target,
  cluster: S.cluster.maxEvents,
  season: S.season.target,
};

/** Every "Make an afternoon of it" rule (M5 plan D6), checked on what the slate produced. */
function checkCluster(block: DetailedBlock, feed: DetailedFeed, input: RankingInput): void {
  const K = S.cluster;
  const items = block.items;
  const info = block.cluster!;
  expect(input.window.horizon).not.toBe("month");
  expect(block.presentation).toBe("cluster");
  expect(items.length).toBeGreaterThanOrEqual(K.minPts);
  expect(items.length).toBeLessThanOrEqual(K.maxEvents);
  // Placed after Starting soon / Free & nearby and before every theme.
  const kinds = feed.blocks.map((b) => b.kind);
  const at = kinds.indexOf("cluster");
  for (const k of ["feature", "starting-soon", "free-nearby"] as const) if (kinds.includes(k)) expect(kinds.indexOf(k)).toBeLessThan(at);
  kinds.forEach((k, i) => (k === "theme" ? expect(i).toBeGreaterThan(at) : undefined));
  // Quality, stated hours, and a shared >= 2 h window that every slot covers, inside one going-out day.
  const ws = Date.parse(info.window.start);
  const we = Date.parse(info.window.end);
  expect(we - ws).toBeGreaterThanOrEqual(K.minOverlapMin * 60_000);
  expect(ws).toBeGreaterThanOrEqual(input.now.getTime());
  expect(we).toBeLessThanOrEqual(Date.parse(input.window.end));
  expect(we).toBeLessThanOrEqual(nextDayBoundary(new Date(ws)).getTime());
  for (const i of items) {
    expect(i.candidate.quality).toBeGreaterThanOrEqual(K.minQuality);
    expect(i.slot.allDay).toBe(false);
    expect(i.slot.end, "a stated end, never the assumed +3 h").not.toBeNull();
    expect(Date.parse(i.slot.start)).toBeLessThanOrEqual(ws);
    expect(effectiveEnd(i.slot)).toBeGreaterThanOrEqual(we);
    expect(i.explanation).toBeNull();
  }
  // Numbered by start time.
  const starts = items.map((i) => Date.parse(i.slot.start));
  expect(starts).toEqual([...starts].sort((a, b) => a - b));
  // Connected within eps; the footer's walk is the longest pair.
  const pts = items.map((i) => i.candidate);
  let longest = 1;
  pts.forEach((a, x) => {
    expect(pts.some((b, y) => y !== x && haversineM(a, b) <= K.epsM)).toBe(true);
    pts.forEach((b, y) => {
      if (y > x) longest = Math.max(longest, walkMinutes(a, b));
    });
  });
  expect(info.walkMinutes).toBe(longest);
  // >= 2 venues that are really apart, library programs at most half, majority name.
  const named = pts.filter((p) => p.venue !== null);
  expect(named.some((a) => named.some((b) => haversineM(a, b) > K.samePlaceM))).toBe(true);
  const tpl = items.filter((i) => i.candidate.sources.includes(TPL)).length;
  expect(tpl).toBeLessThanOrEqual(libraryLimit(items.length));
  expect(info.neighbourhood).toBe(majorityName(pts.map((p) => p.neighbourhood)));
  expect(block.title).toMatch(/^Make an? (afternoon|evening|day) of it$/);
}

function count<T>(items: readonly T[], key: (t: T) => readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of items) for (const k of key(it)) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

/** Every slate rule, checked against what composeFeed actually produced. */
function checkFeed(feed: DetailedFeed, input: RankingInput): void {
  const nowMs = input.now.getTime();
  const windowEnd = Date.parse(input.window.end);
  const eligible = input.candidates.filter(
    (c) =>
      matchesFilters(c, input.filters, input.origin) &&
      !input.signals.dismissed.has(c.id) &&
      c.slots.some((s) => effectiveEnd(s) > nowMs && Date.parse(s.start) < windowEnd),
  );
  expect(feed.eligible).toBe(eligible.length);
  expect(feed.thin).toBe(eligible.length < 5);

  const all = feed.blocks.flatMap((b) => b.items);
  const ids = all.map((i) => i.candidate.id);
  expect(new Set(ids).size).toBe(ids.length); // at most once in the whole feed
  const groups = all.map((i) => i.candidate.duplicateGroup).filter((g): g is string => g !== null);
  expect(new Set(groups).size).toBe(groups.length); // one per duplicate group
  // Nothing eligible is lost, except a second member of a used duplicate group.
  const placed = new Set(ids);
  for (const c of eligible) if (!placed.has(c.id)) expect(c.duplicateGroup !== null && groups.includes(c.duplicateGroup)).toBe(true);

  for (const block of feed.blocks) {
    expect(block.items.length).toBeGreaterThan(0);
    // A theme never consists only of library programs (that's what "At the library" is for).
    if (block.kind === "theme") {
      expect(block.items.every((i) => i.candidate.sources.length === 1 && i.candidate.sources[0] === TPL)).toBe(false);
    }
    block.items.forEach((item, index) => {
      const c = item.candidate;
      expect(input.signals.dismissed.has(c.id)).toBe(false);
      expect(matchesFilters(c, input.filters, input.origin)).toBe(true);
      // The placement's slot is the first one in the window that hasn't ended.
      expect(item.slot).toEqual(c.slots.find((s) => effectiveEnd(s) > nowMs && Date.parse(s.start) < windowEnd));
      const explainable =
        block.kind === "feature" || block.kind === "wildcard" || (block.presentation === "carousel" && index % 4 === 0);
      if (!explainable) expect(item.explanation).toBeNull();
      if (item.explanation) assertGrounded(item, input.now, feed.c);
    });
    if (block.kind === "more") continue;

    const target = TARGET[block.kind];
    if (target) expect(block.items.length).toBeLessThanOrEqual(target);
    const venueCap = block.kind === "library" ? S.library.venueCap : S.venueCapPerBlock;
    for (const n of count(block.items, (i) => (i.candidate.venue ? [i.candidate.venue] : [])).values()) expect(n).toBeLessThanOrEqual(venueCap);

    // Share caps: applied wherever the pool had an alternative, counted against the block's full size.
    const cats = count(block.items, (i) => [i.candidate.category]);
    const srcs = count(block.items, (i) => i.candidate.sources);
    // The cluster picks by place and time: no category cap, and a library share instead of the source cap.
    const catRule = block.kind !== "theme" && block.kind !== "feature" && block.kind !== "cluster" && block.debug.poolCategories > 1;
    // Big this season is the City's picks by definition: no source cap either.
    const srcRule = block.kind !== "library" && block.kind !== "feature" && block.kind !== "cluster" && block.kind !== "season" && block.debug.poolSources > 1;
    if (catRule && target) expect(block.debug.categoryLimit).toBe(block.kind === "wildcard" ? 1 : capCount(target, 0.4));
    if (srcRule && target) expect(block.debug.sourceLimit).toBe(capCount(target, 0.5));
    if (block.debug.categoryLimit !== null) for (const n of cats.values()) expect(n).toBeLessThanOrEqual(block.debug.categoryLimit);
    if (block.debug.sourceLimit !== null) for (const n of srcs.values()) expect(n).toBeLessThanOrEqual(block.debug.sourceLimit);
    // A full block meets the percentages literally (where ⌊share·target⌋ ≥ 1; the wildcard's 2 is distinct instead).
    if (target && block.items.length === target) {
      if (catRule && target * 0.4 >= 1) for (const n of cats.values()) expect(n / target).toBeLessThanOrEqual(0.4);
      if (srcRule && target * 0.5 >= 1) for (const n of srcs.values()) expect(n / target).toBeLessThanOrEqual(0.5);
    }

    if (block.kind === "feature") {
      expect(block.items).toHaveLength(1);
      expect(block.items[0]!.candidate.duplicateGroup).toBeNull();
    }
    if (block.kind === "library") expect(block.items.every((i) => i.candidate.sources.includes(TPL))).toBe(true);
    if (block.kind === "wildcard") {
      expect(block.items.every((i) => i.candidate.quality >= 0.6 && i.bucket === "wildcard")).toBe(true);
      expect(cats.size).toBe(block.items.length);
    }
    if (block.kind === "theme" || block.kind === "library" || block.kind === "plan-ahead" || block.kind === "ending-soon") {
      expect(block.items.length).toBeGreaterThanOrEqual(3);
    }
    if (block.kind === "ending-soon") {
      for (const i of block.items) expect(i.candidate.kind !== "single" && Date.parse(i.candidate.finalEnd) <= windowEnd).toBe(true);
    }
    if (block.kind === "plan-ahead") {
      for (const i of block.items) expect(Date.parse(i.slot.start) - nowMs).toBeGreaterThanOrEqual(3 * 24 * 3600_000);
    }
    if (block.kind === "season") {
      // big-events D6: featured events only, at least two, right after the Feature.
      expect(block.items.every((i) => i.candidate.facts.featured === true)).toBe(true);
      expect(block.items.length).toBeGreaterThanOrEqual(S.season.min);
      expect(feed.blocks.indexOf(block)).toBe(feed.blocks[0]!.kind === "feature" ? 1 : 0);
    }
    if (block.kind === "cluster") checkCluster(block, feed, input);
    else expect(block.cluster).toBeUndefined();
    if (block.kind === "free-nearby") {
      // Today/Week only, needs an origin, a stated free price, within 20 min, at least 3, closest first.
      expect(input.window.horizon).not.toBe("month");
      expect(input.origin).toBeTruthy();
      expect(block.items.length).toBeGreaterThanOrEqual(S.freeNearby.min);
      const walks = block.items.map((i) => walkMinutes(input.origin!, i.candidate));
      for (const i of block.items) expect(i.candidate.price.status).toBe("free");
      for (const w of walks) expect(w).toBeLessThanOrEqual(S.freeNearby.maxWalkMin);
      expect(walks).toEqual([...walks].sort((a, b) => a - b));
    }
  }
  if (!input.origin) expect(feed.blocks.some((b) => b.kind === "free-nearby")).toBe(false);
  expect(feed.blocks.filter((b) => b.kind === "cluster").length).toBeLessThanOrEqual(1);
}

// Synthetic duplicate pairs over the real data: each pair = two City events in one group.
const city = weekReal.candidates.filter((c) => !c.sources.includes(TPL));
const withDuplicates: Candidate[] = weekReal.candidates.map((c) => {
  const i = city.indexOf(c);
  if (i >= 0 && i < 40) return { ...c, duplicateGroup: `dup-${Math.floor(i / 2)}` };
  // big-events D6: the next 12 City events are featured, so every check above sees "Big this season".
  return i >= 40 && i < 52 ? { ...c, facts: { ...c.facts, featured: true as const } } : c;
});

const FILTERS: [string, FeedFilters][] = [
  ["none", NO_FILTERS],
  ["free", { ...NO_FILTERS, free: true }],
  ["under $25", { ...NO_FILTERS, under25: true }],
  ["music + stage", { ...NO_FILTERS, categories: ["music-nightlife", "stage-screen"] }],
  ["learn-make only", { ...NO_FILTERS, categories: ["learn-make"] }],
  ["Annex", { ...NO_FILTERS, neighbourhood: "Annex" }],
  ["free + arts", { ...NO_FILTERS, free: true, categories: ["arts-exhibitions"] }],
];
const morning = new Date("2026-11-30T15:30:00Z");
const evening = new Date("2026-11-30T23:30:00Z");
const saturdayNoon = new Date("2026-12-05T17:00:00Z");
const HORIZONS: [string, Partial<RankingInput>][] = [
  ["week", {}],
  ["today 10:30", { now: morning, window: horizonWindow("today", morning) }],
  ["today 18:30", { now: evening, window: horizonWindow("today", evening) }],
  // Saturday noon: the real week holds a Today neighbourhood cluster here (M5).
  ["today Sat 12:00", { now: saturdayNoon, window: horizonWindow("today", saturdayNoon) }],
  ["month", { window: { ...weekReal.window, horizon: "month" } }],
];

describe("slate constraints (property checks over the real week)", () => {
  for (const [hName, h] of HORIZONS) {
    for (const [fName, filters] of FILTERS) {
      it(`${hName}, filters ${fName}, 3 seeds`, () => {
        for (const seed of [1, 7, 20261130]) {
          const input = weekInput({ ...h, filters, seed, candidates: withDuplicates });
          checkFeed(composeFeedDetailed(input), input);
        }
      });
    }
  }

  // With an origin: proximity ranking, the walk filter and "Free & nearby" under the same rules.
  const ORIGINS: [string, LatLng][] = [
    ["Union Station", { lat: 43.6453, lng: -79.3806 }],
    ["Kensington", { lat: 43.6547, lng: -79.4005 }],
    ["Scarborough", { lat: 43.7764, lng: -79.2318 }],
  ];
  for (const [hName, h] of HORIZONS) {
    for (const [oName, origin] of ORIGINS) {
      it(`${hName}, from ${oName}, no filter / free / walk 10 / walk 30`, () => {
        for (const filters of [NO_FILTERS, { ...NO_FILTERS, free: true }, { ...NO_FILTERS, walk: 10 }, { ...NO_FILTERS, walk: 30 }]) {
          const input = weekInput({ ...h, filters, origin, candidates: withDuplicates });
          checkFeed(composeFeedDetailed(input), input);
        }
      });
    }
  }

  it("dismissed events never appear, even with personalisation off", () => {
    const cold = composeFeed(weekInput());
    const top = cold.blocks.filter((b) => b.kind !== "more").flatMap((b) => b.items.map((i) => i.candidate));
    const log: SignalEvent[] = top.slice(0, 10).map((c) => ({ type: "dismiss", at: weekNow.getTime(), eventId: c.id, category: c.category, venue: c.venue }));
    for (const personalisation of [true, false]) {
      const input = weekInput({ signals: summariseSignals(log, weekNow), personalisation });
      const feed = composeFeedDetailed(input);
      checkFeed(feed, input);
      expect(feed.eligible).toBe(weekReal.candidates.length - 10);
    }
  });

  it("is thin below 5 eligible events, and empty without error at 0", () => {
    const thin = composeFeed(weekInput({ filters: { ...NO_FILTERS, neighbourhood: "Annex", free: true } }));
    expect(thin.eligible).toBeLessThan(5);
    expect(thin.thin).toBe(true);
    const none = composeFeed(weekInput({ candidates: [] }));
    expect(none).toEqual({ blocks: [], eligible: 0, thin: true });
  });

  it("Starting soon is Today only, and uses tickets for one or two items within 2 h", () => {
    expect(composeFeed(weekInput()).blocks.some((b) => b.kind === "starting-soon")).toBe(false);
    const feed = composeFeed(weekInput({ now: evening, window: horizonWindow("today", evening) }));
    const soon = feed.blocks.find((b) => b.kind === "starting-soon");
    expect(soon).toBeDefined();
    const within2h = soon!.items.every((i) => Date.parse(i.slot.start) - evening.getTime() <= 120 * 60_000);
    expect(soon!.presentation).toBe(soon!.items.length <= 2 && within2h ? "tickets" : "rows");
  });

  it("Starting soon never holds an all-day slot that hasn't begun", () => {
    const late = new Date("2026-12-01T04:00:00Z"); // Mon 23:00 EST
    const exhibition = makeCandidate({
      id: "allday-tomorrow",
      slots: [{ start: "2026-12-01T05:00:00Z", end: null, allDay: true }],
      finalEnd: "2026-12-02T05:00:00Z",
    });
    // Three late gigs (one becomes the Feature); different venues so the venue cap doesn't bite.
    const gigs = [0, 1, 2].map((i) =>
      makeCandidate({ venue: `Club ${i}`, slots: [{ start: "2026-12-01T05:00:00Z", end: "2026-12-01T06:00:00Z", allDay: false }] }),
    );
    const feed = composeFeed(weekInput({ now: late, window: horizonWindow("today", late), candidates: [exhibition, ...gigs] }));
    const soon = feed.blocks.find((b) => b.kind === "starting-soon");
    expect(soon?.items.length).toBe(2);
    expect(soon!.items.some((i) => i.candidate.id === exhibition.id)).toBe(false);
    expect(feed.blocks.flatMap((b) => b.items).some((i) => i.candidate.id === exhibition.id)).toBe(true);
  });
});

describe("wildcard", () => {
  // 15 recent saves: c = 0.6, and a strong liking for whatever category they were in.
  const likes = (category: Category): SignalSummary =>
    summariseSignals(
      Array.from({ length: 15 }, (_, i) => ({ type: "save" as const, at: weekNow.getTime() - i * 3600_000, eventId: `p${i}`, category, venue: null })),
      weekNow,
    );
  const wildcardOf = (feed: DetailedFeed) => feed.blocks.find((b) => b.kind === "wildcard");

  it("with c ≥ 0.5 leaves out the categories the person likes, and says 'outside your usual'", () => {
    const cold = wildcardOf(composeFeedDetailed(weekInput()));
    expect(cold?.title).toBe("Something different");
    // Like the category the cold-start wildcard would lead with: it must leave the wildcard.
    const liked = cold!.items[0]!.candidate.category;
    const feed = composeFeedDetailed(weekInput({ signals: likes(liked) }));
    expect(feed.c).toBeGreaterThanOrEqual(0.5);
    const wild = wildcardOf(feed);
    expect(wild?.title).toBe("A little outside your usual");
    expect(wild!.items.length).toBeGreaterThan(0);
    for (const i of wild!.items) expect(i.candidate.category).not.toBe(liked);
  });

  it("below c = 0.5 it is 'Something different' and may include any category", () => {
    const few = summariseSignals([{ type: "save", at: weekNow.getTime(), eventId: "p", category: "family", venue: null }], weekNow);
    const feed = composeFeedDetailed(weekInput({ signals: few }));
    expect(feed.c).toBeLessThan(0.5);
    expect(wildcardOf(feed)?.title).toBe("Something different");
  });
});

describe("big-events D6: Big this season", () => {
  const start = weekNow.getTime() + 6 * 3600_000; // inside Today, Week and Month
  const ev = (over: Partial<Candidate> = {}) =>
    makeCandidate({ slots: [{ start: new Date(start).toISOString(), end: new Date(start + 2 * 3600_000).toISOString(), allDay: false }], finalEnd: new Date(start + 2 * 3600_000).toISOString(), ...over });
  const featured = (over: Partial<Candidate> = {}) => ev({ quality: 0.3, facts: { featured: true }, ...over });
  const top = () => ev({ quality: 1, uniqueness: 1 });
  const fillers = () => Array.from({ length: 5 }, () => ev({ quality: 0.5, category: "family" }));
  const horizons: [string, Partial<RankingInput>][] = [
    ["today", { window: horizonWindow("today", weekNow) }],
    ["week", {}],
    ["month", { window: { ...weekReal.window, horizon: "month" } }],
  ];
  const seasonOf = (feed: DetailedFeed) => feed.blocks.find((b) => b.kind === "season");

  for (const [name, h] of horizons) {
    it(`${name}: two featured → a carousel right after the Feature, led by the featured reason`, () => {
      // Uniqueness 1 (0.4) outweighs featured (0.25): only the block's preference leads with "Featured".
      const [f1, f2] = [featured({ uniqueness: 1 }), featured({ uniqueness: 1 })];
      const input = weekInput({ ...h, candidates: [top(), f1!, f2!, ...fillers()] });
      const feed = composeFeedDetailed(input);
      checkFeed(feed, input);
      expect(feed.blocks.map((b) => b.kind).slice(0, 2)).toEqual(["feature", "season"]);
      const season = seasonOf(feed)!;
      expect(season).toMatchObject({ id: "season", title: "Big this season", presentation: "carousel" });
      expect(season.items.map((i) => i.candidate.id).sort()).toEqual([f1!.id, f2!.id].sort());
      expect(season.items[0]!.explanation).toEqual({ term: "featured", text: "Featured on the City of Toronto's events calendar" });
    });
  }

  it("one featured (or two, one of them the Feature) → no block; the event still shows once", () => {
    const lone = featured();
    const feed = composeFeedDetailed(weekInput({ candidates: [top(), lone, ...fillers()] }));
    expect(seasonOf(feed)).toBeUndefined();
    expect(feed.blocks.flatMap((b) => b.items).filter((i) => i.candidate.id === lone.id)).toHaveLength(1);
    const asFeature = composeFeedDetailed(weekInput({ candidates: [featured({ quality: 1, uniqueness: 1 }), featured(), ...fillers()] }));
    expect(asFeature.blocks[0]!.items[0]!.candidate.facts.featured).toBe(true);
    expect(seasonOf(asFeature)).toBeUndefined();
  });

  it("keeps the usual caps: ≤ 2 per venue, ≤ 2 of one category (of 6), at most 6", () => {
    const pool = [
      ...Array.from({ length: 5 }, () => featured({ venue: "Distillery District", category: "food-markets" })),
      ...Array.from({ length: 5 }, () => featured({ category: "arts-exhibitions" })),
      ...Array.from({ length: 5 }, () => featured({ category: "community-culture" })),
    ];
    const input = weekInput({ candidates: [top(), ...pool, ...fillers()] });
    const feed = composeFeedDetailed(input);
    checkFeed(feed, input);
    const items = seasonOf(feed)!.items;
    expect(items).toHaveLength(S.season.target);
    expect(items.filter((i) => i.candidate.venue === "Distillery District").length).toBeLessThanOrEqual(S.venueCapPerBlock);
    for (const n of count(items, (i) => [i.candidate.category]).values()) expect(n).toBeLessThanOrEqual(capCount(6, S.categoryShare));
  });

  it("a featured event merged with a library record doesn't turn on a source cap (review: block stopped at 3)", () => {
    const cats = ["food-markets", "arts-exhibitions", "community-culture"] as const;
    const pool = Array.from({ length: 6 }, (_, i) =>
      featured({ category: cats[i % 3], venue: `Venue ${i}`, ...(i === 0 ? { sources: [CITY, TPL] } : { sources: [CITY] }) }),
    );
    const input = weekInput({ candidates: [top(), ...pool, ...fillers()] });
    const feed = composeFeedDetailed(input);
    checkFeed(feed, input);
    expect(seasonOf(feed)!.items).toHaveLength(S.season.target);
  });

  it("on the real week with featured events, each appears once in the whole feed", () => {
    for (const [name, h] of horizons) {
      const input = weekInput({ ...h, candidates: withDuplicates });
      const feed = composeFeedDetailed(input);
      checkFeed(feed, input);
      // Monday's Today holds too few of the 12 marked events; Week and Month hold them all.
      if (name !== "today") expect(seasonOf(feed)?.items.length).toBeGreaterThanOrEqual(S.season.min);
      const ids = feed.blocks.flatMap((b) => b.items).filter((i) => i.candidate.facts.featured).map((i) => i.candidate.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe("Make an afternoon of it", () => {
  const sat = { start: "2026-12-05T19:00:00Z", end: "2026-12-05T22:00:00Z", allDay: false }; // Sat 2-5 pm

  it("the real week yields one on Week and on Saturday's Today (real places, real times), none on Month", () => {
    const input = weekInput();
    const feed = composeFeedDetailed(input);
    const block = feed.blocks.find((b) => b.kind === "cluster");
    expect(block).toBeDefined();
    checkCluster(block!, feed, input);
    const todayInput = weekInput({ now: saturdayNoon, window: horizonWindow("today", saturdayNoon) });
    const today = composeFeedDetailed(todayInput);
    const todayBlock = today.blocks.find((b) => b.kind === "cluster");
    expect(todayBlock?.cluster?.when).toMatch(/^this (afternoon|morning)$|^tonight$/);
    checkCluster(todayBlock!, today, todayInput);
    const month = composeFeedDetailed(weekInput({ window: { ...weekReal.window, horizon: "month" } }));
    expect(month.blocks.some((b) => b.kind === "cluster")).toBe(false);
  });

  it("no qualifying cluster -> no block; the Feature's event never doubles as a member", () => {
    // Three events about 2 km apart: nothing within 500 m of anything.
    const apart = [0, 1, 2].map((i) => makeCandidate({ venue: `Far ${i}`, neighbourhood: "Annex", lat: 43.65 + i * 0.018, slots: [sat] }));
    expect(composeFeedDetailed(weekInput({ candidates: apart })).blocks.some((b) => b.kind === "cluster" || b.cluster)).toBe(false);
    // Side by side (220 m apart) they would qualify, but the best one is the Feature: two left, no block.
    const close = apart.map((c, i) => ({ ...c, lat: 43.65 + i * 0.002 }));
    expect(composeFeedDetailed(weekInput({ candidates: close })).blocks.some((b) => b.kind === "cluster")).toBe(false);
    // A fourth nearby makes three after the Feature.
    const four = [...close, { ...close[0]!, id: "fourth", slug: "fourth", venue: "Far 3", lat: 43.6535 }];
    const input = weekInput({ candidates: four });
    const feed = composeFeedDetailed(input);
    const block = feed.blocks.find((b) => b.kind === "cluster");
    expect(block?.items).toHaveLength(3);
    expect(block?.cluster?.when).toBe("Saturday afternoon");
    expect(block?.title).toBe("Make an afternoon of it");
    checkFeed(feed, input);
  });

  it("a dismissed member leaves the feed; the rest still obey every rule", () => {
    const first = composeFeedDetailed(weekInput()).blocks.find((b) => b.kind === "cluster")!;
    const gone = first.items[0]!.candidate;
    const log: SignalEvent[] = [{ type: "dismiss", at: weekNow.getTime(), eventId: gone.id, category: gone.category, venue: gone.venue }];
    const input = weekInput({ signals: summariseSignals(log, weekNow) });
    const feed = composeFeedDetailed(input);
    checkFeed(feed, input);
    expect(feed.blocks.flatMap((b) => b.items).some((i) => i.candidate.id === gone.id)).toBe(false);
  });
});

describe("determinism", () => {
  it("same seed + same input ⇒ identical feed; another seed may reorder", () => {
    const a = composeFeed(weekInput({ seed: 42 }));
    const b = composeFeed(weekInput({ seed: 42, candidates: [...weekReal.candidates].reverse() }));
    expect(b).toEqual(a);
    const order = (f: ReturnType<typeof composeFeed>) => f.blocks.flatMap((x) => x.items.map((i) => i.candidate.id)).join();
    const seeds = [1, 2, 3, 4, 5].map((seed) => order(composeFeed(weekInput({ seed }))));
    expect(new Set(seeds).size).toBeGreaterThan(1);
  });

  it("dailySeed is stable within a going-out day and rolls at 05:00 Toronto", () => {
    const s = (iso: string) => dailySeed("device-salt", new Date(iso));
    expect(s("2026-11-30T15:00:00Z")).toBe(s("2026-12-01T09:59:00Z")); // Mon 10:00 → Tue 04:59 EST
    expect(s("2026-12-01T10:00:00Z")).not.toBe(s("2026-12-01T09:59:00Z")); // Tue 05:00
    expect(dailySeed("other-salt", new Date("2026-11-30T15:00:00Z"))).not.toBe(s("2026-11-30T15:00:00Z"));
  });
});

describe("evaluation on the real week (cold start)", () => {
  const seeds = [1, 2, 3, 99, 2026];
  it.each(seeds)("seed %i: diverse, library-fair and capped", (seed) => {
    const input = weekInput({ seed });
    const feed = composeFeedDetailed(input);
    checkFeed(feed, input);
    const curated = feed.blocks.filter((b) => b.kind !== "more");
    const present = new Set(weekReal.candidates.map((c) => c.category));
    const shown = new Set(curated.flatMap((b) => b.items.map((i) => i.candidate.category)));
    expect(present.size).toBe(8);
    expect(shown.size).toBeGreaterThanOrEqual(5);

    const nonLibrary = curated.filter((b) => b.kind !== "library");
    for (const b of nonLibrary) {
      const tpl = b.items.filter((i) => i.candidate.sources.includes(TPL)).length;
      expect(tpl / b.items.length).toBeLessThanOrEqual(0.5);
    }
    const library = feed.blocks.find((b) => b.kind === "library");
    expect(library?.items.length).toBeGreaterThanOrEqual(3);
    expect(feed.blocks.filter((b) => b.kind === "theme").length).toBeGreaterThanOrEqual(2);
  });
});

describe("a persona who saved 15 music events", () => {
  const music = (n: number): SignalEvent[] =>
    Array.from({ length: n }, (_, i) => ({
      type: "save",
      at: weekNow.getTime() - i * 3600_000,
      eventId: `past-music-${i}`, // past events, not in this week's payload
      category: "music-nightlife",
      venue: null,
    }));
  /** Σ 1/(1+position) over music cards in reading order: higher = music sits earlier. */
  const musicWeight = (feed: ReturnType<typeof composeFeed>) =>
    feed.blocks
      .flatMap((b) => b.items)
      .reduce((sum, item, pos) => sum + (item.candidate.category === "music-nightlife" ? 1 / (1 + pos) : 0), 0);

  it("moves music up without breaking the category cap", () => {
    const signals = summariseSignals(music(15), weekNow);
    const input = weekInput({ signals });
    const feed = composeFeedDetailed(input);
    expect(feed.c).toBeCloseTo(0.6);
    checkFeed(feed, input);
    expect(musicWeight(feed)).toBeGreaterThan(musicWeight(composeFeed(weekInput())));
    expect(feed.blocks[0]!.items[0]!.candidate.category).toBe("music-nightlife");
    const relevance = feed.blocks.flatMap((b) => b.items).filter((i) => i.explanation?.term === "relevance");
    for (const i of relevance) expect(i.candidate.category).toBe("music-nightlife");
  });

  it("with c < 0.5 (5 saves) never claims relevance", () => {
    const feed = composeFeedDetailed(weekInput({ signals: summariseSignals(music(5), weekNow) }));
    expect(feed.c).toBeLessThan(0.5);
    expect(feed.blocks.flatMap((b) => b.items).some((i) => i.explanation?.term === "relevance")).toBe(false);
  });

  it("personalisation off ranks exactly as cold start", () => {
    const off = composeFeed(weekInput({ signals: summariseSignals(music(15), weekNow), personalisation: false }));
    expect(off).toEqual(composeFeed(weekInput({ signals: EMPTY_SIGNALS })));
  });
});

describe("performance", () => {
  it("composes 400 real candidates, cluster step included, within the 15 ms budget", () => {
    const input = weekInput({ candidates: weekReal.candidates.slice(0, 400) });
    composeFeed(input);
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      composeFeed({ ...input, seed: i });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.info(`composeFeed(400) median ${times[3]!.toFixed(1)} ms, all ${times.map((t) => t.toFixed(1)).join(" / ")}`);
    expect(times[3]!).toBeLessThan(15);
  });

  it("composes 1,500 candidates in well under 100 ms", () => {
    const input = weekInput({ candidates: scaledCandidates(1500) });
    composeFeed(input); // warm up
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      composeFeed({ ...input, seed: i });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[2]!;
    console.info(`composeFeed(1500) median ${median.toFixed(1)} ms, all ${times.map((t) => t.toFixed(1)).join(" / ")}`);
    expect(median).toBeLessThan(100);
  });
});

describe("M6: buckets and allocation on the slate", () => {
  // A learned profile from the replay harness (music + free, 60 sessions): real M6 signal fields.
  const learned = replay(PERSONAS[0]!, 60, 1).signals;

  it.each([1, 2, 3, 99])("seed %i: every hard constraint holds with a learned profile, and buckets follow plan D4", (seed) => {
    const input = weekInput({ signals: learned, seed });
    const feed = composeFeedDetailed(input);
    expect(feed.c).toBeGreaterThanOrEqual(0.5);
    checkFeed(feed, input);
    for (const b of feed.blocks) {
      for (const item of b.items) {
        const tagged = bucketFor(item.candidate.category, item.candidate.quality, learned.categoryAffinity, feed.c);
        expect(item.bucket).toBe(b.kind === "wildcard" ? "wildcard" : tagged);
        assertAdjacentGrounded(item, learned);
        // "Something different" only in the wildcard block; elsewhere a wildcard-bucket card gets ordinary reasons.
        if (item.explanation?.term === "wildcard") expect(b.kind).toBe("wildcard");
        if (item.explanation?.term === "adjacent") expect(["theme", "more"]).toContain(b.kind);
      }
    }
  });

  it("the head of More follows the allocation's shares", () => {
    const input = weekInput({ signals: learned, seed: 5 });
    const feed = composeFeedDetailed(input);
    const more = feed.blocks.find((b) => b.kind === "more")!.items;
    const head = more.slice(0, S.moreMmrDepth);
    const { allocation } = allocate(learned.bandit, feed.c, 5);
    for (const b of ["familiar", "adjacent", "wildcard"] as const) {
      const n = head.filter((i) => i.bucket === b).length;
      const want = allocation[b] * head.length;
      const available = more.filter((i) => i.bucket === b).length;
      // A bucket that runs dry gives every card it has; the others take its positions.
      if (available < want) expect(n).toBe(available);
      else expect(n).toBeGreaterThanOrEqual(want - 1.5);
    }
    expect(head.filter((i) => i.bucket === "wildcard").length).toBeLessThanOrEqual(Math.ceil(rankingConfig.bandit.wildcardMax * head.length));
  });

  describe("theme blocks: the familiar share follows the allocation, but never shortens the block", () => {
    const sat = (h: number) => ({ start: `2026-12-05T${String(15 + h).padStart(2, "0")}:00:00Z`, end: `2026-12-05T${String(17 + h).padStart(2, "0")}:00:00Z`, allDay: false });
    // Spread 2 km apart so no "afternoon of it" cluster forms; distinct venues; one source.
    const ev = (i: number, category: Category, subcategories: string[] = []) =>
      makeCandidate({ id: `t${i}`, category, subcategories, lat: 43.6 + i * 0.02, venue: `V${i}`, neighbourhood: `N${i}`, slots: [sat(i % 4)] });
    const musicFan = summariseSignals(
      Array.from({ length: 30 }, (_, i) => ({ type: "save" as const, at: weekNow.getTime(), eventId: `m${i}`, category: "music-nightlife" as const, venue: null })),
      weekNow,
    );
    const theme = (candidates: Candidate[], signals: SignalSummary) =>
      composeFeedDetailed(weekInput({ candidates, signals })).blocks.find((b) => b.id === "theme:live-music")!;

    it("c = 1, prior 60 %: 5 of 8 familiar, the rest adjacent music-tagged community events", () => {
      const pool = [...Array.from({ length: 9 }, (_, i) => ev(i, "music-nightlife")), ...[20, 21, 22].map((i) => ev(i, "community-culture", ["music"]))];
      const block = theme(pool, musicFan);
      expect(block.items).toHaveLength(8);
      expect(block.items.filter((i) => i.bucket === "familiar")).toHaveLength(Math.round(0.6 * 8));
      expect(block.items.filter((i) => i.bucket === "adjacent")).toHaveLength(3);
      // Cold start has no allocation: the same pool gives the best 8 by score, all quality.
      expect(theme(pool, EMPTY_SIGNALS).items.every((i) => i.bucket === "quality")).toBe(true);
    });

    it("below c = 0.5 it fills by score: two music saves don't push music out of Live music (review repro, real week)", () => {
      const block = (signals: SignalSummary) => composeFeedDetailed(weekInput({ signals })).blocks.find((b) => b.id === "theme:live-music")!;
      expect(block(EMPTY_SIGNALS).items.every((i) => i.candidate.category === "music-nightlife")).toBe(true);
      const two = weekInput().candidates.filter((c) => c.category === "music-nightlife").slice(0, 2);
      const signals = summariseSignals(two.map((c) => ({ type: "save" as const, at: weekNow.getTime(), eventId: c.id, category: c.category, venue: c.venue })), weekNow);
      expect(composeFeedDetailed(weekInput({ signals })).c).toBeLessThan(rankingConfig.bandit.fullFamiliarFromC);
      // Before the fix a familiar limit of 1 put a food-markets card in slot 2. Now the theme fills by
      // score; the block's MMR (λ 0.3, as at cold start) may still let one alternative in further down.
      const items = block(signals).items.map((i) => i.candidate.category);
      expect(items.slice(0, 5).every((c) => c === "music-nightlife")).toBe(true);
      expect(items.filter((c) => c === "music-nightlife").length).toBeGreaterThanOrEqual(7);
    });

    it("with one alternative it fills on with familiar events instead of ending short", () => {
      const pool = [...Array.from({ length: 9 }, (_, i) => ev(i, "music-nightlife")), ev(20, "community-culture", ["music"])];
      const block = theme(pool, musicFan);
      expect(block.items).toHaveLength(8);
      expect(block.items.filter((i) => i.bucket === "familiar")).toHaveLength(7);
    });
  });
});

describe("performance with a learned profile (M6)", () => {
  const learnedRun = replay(PERSONAS[0]!, 60, 1);
  const signals = learnedRun.signals;
  const median = (label: string, f: (seed: number) => unknown, runs = 7) => {
    f(-1); // warm up
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      f(i);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const m = times[Math.floor(runs / 2)]!;
    console.info(`${label} median ${m.toFixed(1)} ms, all ${times.map((t) => t.toFixed(1)).join(" / ")}`);
    return m;
  };

  it("composes 400 real candidates, personalised (relevance, buckets, allocation), within 15 ms", () => {
    const input = weekInput({ candidates: weekReal.candidates.slice(0, 400), signals });
    expect(composeFeedDetailed(input).c).toBeGreaterThanOrEqual(0.5);
    expect(median("composeFeed(400, personalised)", (seed) => composeFeed({ ...input, seed }))).toBeLessThan(15);
  });

  it("composes 1,500 personalised in well under 100 ms, and Surprise picks in under 15 ms", () => {
    const big = weekInput({ candidates: scaledCandidates(1500), signals });
    expect(median("composeFeed(1500, personalised)", (seed) => composeFeed({ ...big, seed }), 5)).toBeLessThan(100);
    const week = weekInput({ signals });
    expect(median(`surprise(${week.candidates.length})`, (seed) => surprise({ ...week, seed }))).toBeLessThan(15);
    expect(median(`summariseSignals(${learnedRun.log.length} entries)`, () => summariseSignals(learnedRun.log, weekNow))).toBeLessThan(15);
  });
});
