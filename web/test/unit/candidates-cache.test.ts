import { describe, expect, it } from "vitest";
import type { CandidatesResponse, Horizon } from "@/lib/contracts";
import { isUnavailable } from "@/lib/db/pool";
import { candidatesCacheControl, candidatesMemo } from "@/lib/server/candidates";
import { horizonWindow } from "@/lib/time/horizon";

const MIN = 60 * 1000;

function built(horizon: Horizon, now: Date): CandidatesResponse {
  return { window: horizonWindow(horizon, now), generatedAt: now.toISOString(), dataAsOf: null, candidates: [] };
}

function windowEndingIn(horizon: Horizon, seconds: number, now: number): CandidatesResponse {
  return {
    window: { horizon, start: new Date(now).toISOString(), end: new Date(now + seconds * 1000).toISOString() },
    generatedAt: new Date(now).toISOString(),
    dataAsOf: null,
    candidates: [],
  };
}

describe("candidatesMemo", () => {
  it("reuses a payload for 10 minutes but never past window.end", async () => {
    // 04:58 EST on 2026-12-01: today's window ends at 05:00, two minutes later.
    let t = Date.parse("2026-12-01T09:58:00Z");
    let loads = 0;
    const get = candidatesMemo(async (h, now) => {
      loads++;
      return built(h, now);
    }, () => t);

    const first = await get("today");
    expect(first.window.end).toBe("2026-12-01T10:00:00.000Z");
    t += MIN; // 04:59
    expect(await get("today")).toBe(first);
    expect(loads).toBe(1);

    t = Date.parse("2026-12-01T10:00:00Z"); // 05:00: the window has ended
    const next = await get("today");
    expect(loads).toBe(2);
    expect(Date.parse(next.window.end)).toBeGreaterThan(t);
    expect(next.window.end).toBe("2026-12-02T10:00:00.000Z");

    t += 9 * MIN; // inside the 10 minutes again
    expect(await get("today")).toBe(next);
    t += MIN;
    await get("today");
    expect(loads).toBe(3);
  });
});

describe("candidatesCacheControl", () => {
  const now = Date.parse("2026-12-01T09:58:30Z");
  const parse = (header: string) => Object.fromEntries(header.split(", ").map((d) => d.split("=")));

  it("today ending in 90 s: s-maxage ≤ 90, no stale-while-revalidate, browsers never reuse it", () => {
    const header = candidatesCacheControl(windowEndingIn("today", 90, now), now);
    const d = parse(header);
    expect(Number(d["s-maxage"])).toBeLessThanOrEqual(90);
    expect(Number(d["s-maxage"])).toBeGreaterThanOrEqual(1);
    expect(d["max-age"]).toBe("0");
    expect(header).not.toContain("stale-while-revalidate");
    expect(header).toBe("public, max-age=0, s-maxage=90, must-revalidate");
  });

  it("today with hours left: 10 minutes at the CDN, still no stale-while-revalidate", () => {
    expect(candidatesCacheControl(windowEndingIn("today", 5 * 3600, now), now)).toBe("public, max-age=0, s-maxage=600, must-revalidate");
  });

  it("an ended window still gets the 1-second minimum", () => {
    expect(candidatesCacheControl(windowEndingIn("today", -30, now), now)).toBe("public, max-age=0, s-maxage=1, must-revalidate");
  });

  it("week and month keep stale-while-revalidate, capped so it can't outlive window.end", () => {
    expect(candidatesCacheControl(built("week", new Date(now)), now)).toBe("public, max-age=0, s-maxage=600, stale-while-revalidate=3600");
    expect(candidatesCacheControl(built("month", new Date(now)), now)).toBe("public, max-age=0, s-maxage=600, stale-while-revalidate=3600");
    expect(candidatesCacheControl(windowEndingIn("week", 1800, now), now)).toBe("public, max-age=0, s-maxage=600, stale-while-revalidate=1200");
    expect(candidatesCacheControl(windowEndingIn("month", 300, now), now)).toBe("public, max-age=0, s-maxage=300");
  });
});

describe("isUnavailable", () => {
  it("classifies pg's client-side query timeout as unavailable (503, not 500)", () => {
    expect(isUnavailable(new Error("Query read timeout"))).toBe(true);
    expect(isUnavailable(new Error("timeout exceeded when trying to connect"))).toBe(true);
    expect(isUnavailable(Object.assign(new Error("canceling statement"), { code: "57014" }))).toBe(true);
    expect(isUnavailable(Object.assign(new Error("syntax error"), { code: "42601" }))).toBe(false);
    expect(isUnavailable(new Error("something else"))).toBe(false);
  });
});
