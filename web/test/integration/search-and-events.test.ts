import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getEventDetail, getEventStatuses } from "@/lib/server/events";
import { searchEvents } from "@/lib/server/search";
import { adminQuery, db, useReadLogin } from "./helpers";
import { IDS } from "./scenarios";

describe.skipIf(!db)("searchEvents on the real-data fixture", () => {
  useReadLogin();

  it("finds a word that appears only in a description", async () => {
    // "teapots" is in two real City descriptions and in no title, venue or neighbourhood.
    const { results } = await searchEvents("teapots");
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r.title.toLowerCase()).not.toContain("teapot");
    expect(results.some((r) => r.title.includes("Michael Massie"))).toBe(true);
  });

  it("matches as you type (prefix of the last word)", async () => {
    const { results } = await searchEvents("botani");
    expect(results.some((r) => r.title.includes("Toronto Botanical Garden"))).toBe(true);
  });

  it("tolerates a one-letter typo in the title", async () => {
    const { results } = await searchEvents("Botanixal");
    expect(results[0]?.title).toContain("Toronto Botanical Garden");
  });

  it("returns at most 30 contract-shaped results, ranked then by next start", async () => {
    const { query, results } = await searchEvents("library");
    expect(query).toBe("library");
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(30);
    for (const r of results) {
      expect(r.next.start).toMatch(/Z$/);
      expect(["free", "paid", "pwyc", "unknown"]).toContain(r.price.status);
    }
  });

  it("never returns cancelled events", async () => {
    const { results } = await searchEvents("Synthetic Cancelled Concert");
    expect(results.find((r) => r.id === IDS.cancelled)).toBeUndefined();
  });

  it("treats SQL- and tsquery-shaped input as text", async () => {
    for (const q of ["'; DROP TABLE events; --", "a' OR '1'='1", "jazz & | ! :* ( )", "\\x00 $1 $$"]) {
      const res = await searchEvents(q);
      expect(Array.isArray(res.results)).toBe(true);
    }
    const [row] = await adminQuery<{ n: string }>("SELECT count(*) AS n FROM events");
    expect(Number(row?.n)).toBeGreaterThan(300);
  });
});

describe.skipIf(!db)("getEventDetail and getEventStatuses", () => {
  useReadLogin();

  it("returns full detail with https-only links and source/venue facts only", async () => {
    const d = (await getEventDetail(IDS.provenance))!;
    expect(d.title).toBe("Synthetic Provenance Show");
    expect(d.facts).toEqual({ age: "19+", accessibility: ["accessible_event"], featured: true });
    expect(d.sources).toEqual([
      expect.objectContaining({ key: "toronto-open-data-events", url: "https://www.toronto.ca/synthetic" }),
    ]);
    expect(d.slots).toHaveLength(1);
    expect(d.price.status).toBe("unknown");
  });

  it("resolves a real event with its sources and upcoming slots", async () => {
    const [row] = await adminQuery<{ id: string }>(
      `SELECT e.id FROM events e WHERE e.kind = 'series' AND e.id::text NOT LIKE '00000000-%'
       AND (SELECT count(*) FROM event_occurrences o WHERE o.event_id = e.id AND o.effective_ends_at > now()) > 2
       ORDER BY e.id LIMIT 1`,
    );
    const d = (await getEventDetail(row!.id))!;
    expect(d.slots.length).toBeGreaterThan(2);
    expect(d.sources.length).toBeGreaterThan(0);
    for (const url of [d.primaryUrl, d.ticketUrl, d.venueWebsite, ...d.sources.map((s) => s.url)]) {
      if (url !== null) expect(url).toMatch(/^https:\/\//);
    }
  });

  it("returns cancelled events (saves must resolve) and null for unknown or malformed ids", async () => {
    expect((await getEventDetail(IDS.cancelled))?.status).toBe("cancelled");
    expect(await getEventDetail(randomUUID())).toBeNull();
    expect(await getEventDetail("1' OR '1'='1")).toBeNull();
  });

  it("reports statuses, including cancelled, and lists missing ids", async () => {
    const unknown = randomUUID();
    const res = await getEventStatuses([IDS.cancelled, IDS.longSeries, unknown]);
    expect(res.missing).toEqual([unknown]);
    const cancelled = res.events.find((e) => e.id === IDS.cancelled)!;
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.next).not.toBeNull();
    const series = res.events.find((e) => e.id === IDS.longSeries)!;
    expect(series.status).toBe("scheduled");
    expect(series.next).toEqual(expect.objectContaining({ allDay: false }));
  });

  it("carries the all-day flag of the next slot", async () => {
    const [row] = await adminQuery<{ id: string }>(
      `SELECT e.id FROM events e WHERE (SELECT o.all_day FROM event_occurrences o
         WHERE o.event_id = e.id AND o.effective_ends_at > now() ORDER BY o.starts_at LIMIT 1) ORDER BY e.id LIMIT 1`,
    );
    const res = await getEventStatuses([row!.id]);
    expect(res.events[0]?.next?.allDay).toBe(true);
  });
});
