import { describe, expect, it } from "vitest";
import type { SignalEvent, TimeBucket } from "@/lib/contracts";
import { describeProfile, type ProfileDescription } from "@/lib/ranking/describe";
import { summariseSignals } from "@/lib/ranking/signals";
import { joinWords, whyText } from "./explain";

const none: ProfileDescription = { categories: [], price: null, neighbourhood: null, time: null };
const TAIL = " Those rank a little higher. Timing and quality still come first, and some picks are deliberately different.";

const full = (saved: boolean, share = 0.8): ProfileDescription => ({
  categories: [
    { value: "music-nightlife", affinity: 0.7, saved },
    { value: "family", affinity: 0.4, saved },
  ],
  price: { value: "free", affinity: 0.5, saved },
  neighbourhood: { value: "Kensington-Chinatown", affinity: 0.4, saved },
  time: { value: "weekend-evening", affinity: 0.5, saved, dayType: "weekend", dayPart: "evening", share },
});

const now = new Date("2026-12-01T12:00:00Z");
const MIN = 60_000;

describe("whyText", () => {
  it("says 'saving' when current saves back every named dimension", () => {
    expect(whyText(full(true))).toBe(
      "You’ve been saving music & nightlife and family events and free things around Kensington-Chinatown, mostly on weekend evenings." + TAIL,
    );
  });

  it("without current saves, a line true for any positive signal, never 'saving'", () => {
    expect(whyText(full(false))).toBe(
      "From what you’ve saved, opened or tapped in Afield, your feed leans towards music & nightlife and family events and free things around Kensington-Chinatown, mostly on weekend evenings." +
        TAIL,
    );
  });

  it("review repro: 12 music saves, each later unsaved, nothing else: no claim of time spent, links or directions", () => {
    const log: SignalEvent[] = [];
    for (let i = 0; i < 12; i++) {
      const base: Omit<SignalEvent, "type" | "at"> = {
        eventId: `m${i}`,
        category: "music-nightlife",
        venue: null,
        subcategories: ["music"],
        priceBand: "free",
        timeBucket: "weekend-evening",
        neighbourhood: "Annex",
      };
      log.push({ type: "save", at: now.getTime() - 120 * MIN + i, ...base });
      log.push({ type: "unsave", at: now.getTime() - 60 * MIN + i, ...base });
    }
    const text = whyText(describeProfile(summariseSignals(log, now), true)!) ?? "";
    expect(text).toMatch(/^From what you’ve saved, opened or tapped in Afield, your feed leans towards music & nightlife events/);
    expect(text).not.toMatch(/spent time|links|directions|been saving/);
  });

  it("splits saved and other dimensions into their own sentences", () => {
    const mixed: ProfileDescription = {
      categories: [
        { value: "music-nightlife", affinity: 0.7, saved: true },
        { value: "outdoors-active", affinity: 0.35, saved: false },
      ],
      price: null,
      neighbourhood: { value: "Annex", affinity: 0.4, saved: false },
      time: { value: "weekday-late", affinity: 0.4, saved: true, dayType: "weekday", dayPart: "late", share: 0.6 },
    };
    expect(whyText(mixed)).toBe(
      "You’ve been saving music & nightlife events, mostly on weekday late nights. From what you’ve saved, opened or tapped in Afield, your feed also leans towards outdoors & active events around Annex." +
        TAIL,
    );
  });

  it("says 'mostly' only of a real majority of the time-of-day lean", () => {
    expect(whyText(full(true, 0.5))).not.toContain("mostly");
    expect(whyText(full(true, 0.51))).toContain("mostly on weekend evenings");
    // Review repro: saves split evenly over three times of day.
    const times: TimeBucket[] = ["weekend-evening", "weekday-morning", "weekday-afternoon"];
    const log: SignalEvent[] = Array.from({ length: 21 }, (_, i) => ({
      type: "save",
      at: now.getTime() - i * MIN,
      eventId: `s${i}`,
      category: "family",
      venue: null,
      timeBucket: times[i % 3],
    }));
    const d = describeProfile(summariseSignals(log, now), true)!;
    expect(d.time?.share).toBeLessThan(0.5);
    expect(whyText(d)).toBe("You’ve been saving family events." + TAIL);
  });

  it("a saved modifier with no saved family still reads as events", () => {
    expect(whyText({ ...none, price: { value: "under25", affinity: 0.4, saved: true } })).toMatch(/^You’ve been saving things under \$25\./);
    expect(whyText({ ...none, neighbourhood: { value: "Annex", affinity: 0.4, saved: true } })).toMatch(/^You’ve been saving events around Annex\./);
  });

  it("nothing named: null, so the sheet says there isn't enough to go on", () => {
    expect(whyText(none)).toBeNull();
    // A time of day without a majority is all there is: nothing to name.
    expect(whyText({ ...none, time: { value: "weekend-evening", affinity: 0.4, saved: true, dayType: "weekend", dayPart: "evening", share: 0.4 } })).toBeNull();
  });
});

describe("joinWords", () => {
  it("joins with commas and a final and", () => {
    expect(joinWords(["a"])).toBe("a");
    expect(joinWords(["a", "b"])).toBe("a and b");
    expect(joinWords(["a", "b", "c"])).toBe("a, b and c");
  });
});
