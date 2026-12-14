import { describe, expect, it } from "vitest";
import type { CandidatesResponse, Horizon } from "@/lib/contracts";
import { getCandidates } from "@/lib/server/candidates";
import { horizonWindow, slotOverlaps } from "@/lib/time/horizon";
import { adminQuery, db, useReadLogin } from "./helpers";
import { IDS } from "./scenarios";

describe.skipIf(!db)("getCandidates on the real-data fixture, as the afield_read login", () => {
  useReadLogin();
  const now = new Date(db?.now ?? 0);
  const responses = new Map<Horizon, CandidatesResponse>();
  const load = async (h: Horizon) => {
    if (!responses.has(h)) responses.set(h, await getCandidates(h, now));
    return responses.get(h)!;
  };
  const find = (r: CandidatesResponse, id: string) => r.candidates.find((c) => c.id === id);

  it("returns the horizon window from lib/time/horizon and real events from both sources", async () => {
    const today = await load("today");
    expect(today.window).toEqual(horizonWindow("today", now));
    const week = await load("week");
    const sources = new Set(week.candidates.flatMap((c) => c.sources));
    expect(sources).toContain("toronto-open-data-events");
    expect(sources).toContain("tpl-events");
    expect(week.candidates.length).toBeGreaterThan(today.candidates.length);
  });

  it("uses the 05:00 Toronto boundary: 04:30 tomorrow is Today, 05:30 is not", async () => {
    const today = await load("today");
    expect(find(today, IDS.boundaryIn)).toBeDefined();
    expect(find(today, IDS.boundaryOut)).toBeUndefined();
    expect(find(await load("week"), IDS.boundaryOut)).toBeDefined();
  });

  it("groups occurrences by event: ≤ 4 slots earliest first, slotCount counts all, finalEnd beyond 35 days", async () => {
    const month = await load("month");
    const series = find(month, IDS.longSeries)!;
    expect(series.kind).toBe("series");
    expect(series.slotCount).toBe(5);
    expect(series.slots).toHaveLength(4);
    const starts = series.slots.map((s) => s.start);
    expect([...starts].sort()).toEqual(starts);
    expect(Date.parse(series.finalEnd) - now.getTime()).toBeGreaterThan(60 * 24 * 3600 * 1000);

    // Real data: grouped series exist with more slots than shown, and slots stay inside the window.
    const real = month.candidates.filter((c) => c.slotCount > 4 && !c.id.startsWith("00000000-"));
    expect(real.length).toBeGreaterThan(0);
    for (const c of month.candidates) {
      expect(c.slots.length).toBeGreaterThan(0);
      expect(c.slots.length).toBeLessThanOrEqual(Math.min(4, c.slotCount));
      for (const s of c.slots) expect(slotOverlaps(s, month.window)).toBe(true);
    }
    const ids = month.candidates.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("matches the database's grouping exactly for every event in the week", async () => {
    const week = await load("week");
    const expected = await adminQuery<{ event_id: string; n: string }>(
      `SELECT event_id, count(*) AS n FROM v_feed_candidates
       WHERE starts_at < $2 AND effective_ends_at > $1 GROUP BY event_id`,
      [week.window.start, week.window.end],
    );
    const counts = new Map(week.candidates.map((c) => [c.id, c.slotCount]));
    expect(counts.size).toBe(expected.length);
    for (const row of expected) expect(counts.get(row.event_id)).toBe(Number(row.n));
  });

  it("keeps rule: and ai: attributes out of facts", async () => {
    const c = find(await load("today"), IDS.provenance)!;
    expect(c.facts).toEqual({ age: "19+", accessibility: ["accessible_event"], featured: true });
    // M7: rule: and ai: values are ranking-only features.
    expect(c.features).toEqual({ setting: "indoor", social: "solo-friendly", topics: ["visual-art"] });
    for (const candidate of (await load("month")).candidates) {
      expect(Object.keys(candidate.facts).every((k) => ["age", "accessibility", "booking", "languages", "setting", "featured"].includes(k))).toBe(true);
    }
  });

  it("maps an ok https image and the verified time", async () => {
    const c = find(await load("today"), IDS.provenance)!;
    expect(c.image).toEqual({
      kind: "event", url: "https://images.example.test/a.jpg", width: 1200, height: 800,
      color: "#aa3300", alt: "Synthetic Provenance Show", credit: null,
    });
    expect(c.sources).toEqual(["toronto-open-data-events"]);
  });

  it("keeps unknown prices unknown (TPL has no price field), never free", async () => {
    const month = await load("month");
    const tpl = month.candidates.filter((c) => c.sources.includes("tpl-events"));
    expect(tpl.length).toBeGreaterThan(0);
    for (const c of tpl) expect(c.price).toEqual({ status: "unknown", min: null, max: null, currency: null });
    const statuses = new Set(month.candidates.map((c) => c.price.status));
    for (const s of ["free", "paid", "unknown"]) expect(statuses).toContain(s);
    const paid = month.candidates.find((c) => c.price.status === "paid" && c.price.min !== null);
    expect(paid?.price.currency).toBe("CAD");
  });

  it("leaves cancelled events out", async () => {
    for (const h of ["today", "week", "month"] as const) expect(find(await load(h), IDS.cancelled)).toBeUndefined();
  });

  it("is ordered by first slot, then id, and reports dataAsOf as the newest verifiedAt", async () => {
    const week = await load("week");
    const keys = week.candidates.map((c) => `${c.slots[0]!.start}|${c.id}`);
    expect([...keys].sort()).toEqual(keys);
    const newest = week.candidates.map((c) => c.verifiedAt).sort().at(-1);
    expect(week.dataAsOf).toBe(newest);
  });

  it("has all-day slots from the real data", async () => {
    const month = await load("month");
    expect(month.candidates.some((c) => c.slots.some((s) => s.allDay))).toBe(true);
  });
});
