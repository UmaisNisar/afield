import { describe, expect, it } from "vitest";
import { horizonWindow } from "@/lib/time/horizon";
import { feedKey, type FeedKeyInput } from "./feed-key";

const ranked = new Date("2026-12-01T14:00:00Z"); // Tue 09:00 Toronto
const base = (over: Partial<FeedKeyInput> = {}): FeedKeyInput => ({
  context: "",
  data: { window: horizonWindow("today", ranked), generatedAt: ranked.toISOString(), candidates: [] },
  seed: 1,
  personalisation: true,
  now: ranked,
  ...over,
});

describe("feedKey", () => {
  it("is stable while the clock ticks inside the window", () => {
    expect(feedKey(base())).not.toBeNull();
    expect(feedKey(base({ now: new Date("2026-12-02T09:59:00Z") }))).toBe(feedKey(base())); // 04:59
  });

  it("is null once the window has ended (05:00), so an ended window is never ranked", () => {
    expect(feedKey(base({ now: new Date("2026-12-02T10:00:00Z") }))).toBeNull();
  });

  it("changes with the window, the data, the filters, the seed and privacy", () => {
    const key = feedKey(base());
    const later = new Date("2026-12-01T16:00:00Z");
    const newWindow = { window: horizonWindow("today", later), generatedAt: ranked.toISOString(), candidates: [] };
    expect(feedKey(base({ data: newWindow, now: later }))).not.toBe(key);
    expect(feedKey(base({ data: { ...base().data, generatedAt: later.toISOString() } }))).not.toBe(key);
    expect(feedKey(base({ context: "f=free" }))).not.toBe(key);
    expect(feedKey(base({ seed: 2 }))).not.toBe(key);
    expect(feedKey(base({ personalisation: false }))).not.toBe(key);
  });

  it("changes with the origin key, and only with it", () => {
    const key = feedKey(base());
    expect(feedKey(base({ origin: null }))).toBe(key);
    expect(feedKey(base({ origin: "start:095" }))).not.toBe(key);
    expect(feedKey(base({ origin: "start:095" }))).toBe(feedKey(base({ origin: "start:095" })));
    expect(feedKey(base({ origin: "gps:43.655,-79.401" }))).not.toBe(feedKey(base({ origin: "start:095" })));
  });
});
