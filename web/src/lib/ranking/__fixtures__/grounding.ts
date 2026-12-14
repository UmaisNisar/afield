import { expect } from "vitest";
import { endsDayLabel, formatClock, relativeStart } from "@/lib/format/time";
import { nextDayBoundary } from "@/lib/time/horizon";
import { CATEGORIES } from "@/lib/contracts";
import { rankingConfig } from "../config";
import { FEATURED_TEXT, WEATHER_TEXT } from "../explain";
import { neighbours } from "../profile";
import type { FeedItem, SignalSummary } from "../types";

/** Each explanation's fact must match the candidate it sits on. Shared with slate.test.ts. */
export function assertGrounded(item: FeedItem, now: Date, c: number): void {
  const { candidate, slot, explanation } = item;
  if (!explanation) return;
  const text = explanation.text;
  expect(text).not.toMatch(/popular|trending|near|rarely|busy|best-selling/i);
  // A walk is an estimate: it renders only through the estimated style, never as a reason.
  expect(text).not.toMatch(/walk|corner|≈|\bkm\b/i);
  // M7: a setting is said only when a source or venue states it (never an AI label), and only as weather's reason.
  if (/\b(indoors?|outdoors?|rain|snow|cold|hot|heat)\b/i.test(text)) {
    expect(explanation.term).toBe("weather");
    expect(candidate.facts.setting).toBe("indoor");
  }
  const nowMs = now.getTime();
  switch (explanation.term) {
    case "price":
      expect(text).toBe("Free");
      expect(candidate.price.status).toBe("free");
      break;
    case "uniqueness":
      expect(text).toBe("One date only");
      expect(candidate.kind === "single" && candidate.slotCount === 1).toBe(true);
      break;
    case "timing":
      if (text.startsWith("Starts ")) {
        expect(Date.parse(slot.start) - nowMs).toBeLessThanOrEqual(240 * 60_000);
        expect(text).toBe(`Starts ${relativeStart(slot, now)}`);
      } else {
        expect(Date.parse(slot.start)).toBeLessThanOrEqual(nowMs);
        expect(slot.end).not.toBeNull();
        expect(text).toBe(`On now until ${formatClock(new Date(slot.end!))}`);
      }
      break;
    case "urgency": {
      const finalEnd = Date.parse(candidate.finalEnd);
      expect(candidate.kind).not.toBe("single");
      expect(finalEnd).toBeGreaterThan(nowMs);
      if (text === "Last chance") expect(finalEnd).toBeLessThanOrEqual(nextDayBoundary(now).getTime());
      else expect(text).toBe(`Ends ${endsDayLabel(new Date(finalEnd), now, rankingConfig.explain.endsWeekdayWithinDays)}`);
      break;
    }
    case "relevance":
      expect(text).toBe("You might enjoy this");
      expect(c).toBeGreaterThanOrEqual(0.5);
      break;
    case "wildcard":
      expect(text).toBe("Something different");
      expect(item.bucket).toBe("wildcard");
      break;
    case "weather":
      expect(candidate.facts.setting).toBe("indoor");
      expect(Object.values(WEATHER_TEXT)).toContain(text);
      break;
    case "featured":
      expect(text).toBe(FEATURED_TEXT);
      expect(candidate.facts.featured).toBe(true);
      break;
    case "adjacent": {
      // M6: only on adjacent-bucket cards, only once c ≥ 0.5. A named family must be a liked,
      // saved neighbour: assertAdjacentGrounded checks that against the profile.
      expect(item.bucket).toBe("adjacent");
      expect(c).toBeGreaterThanOrEqual(0.5);
      const phrases = Object.values(rankingConfig.adjacency.phrases);
      if (text !== "A little outside your usual") {
        const named = /^Close to the (.+) you save$/.exec(text)?.[1];
        expect(phrases).toContain(named);
      }
      break;
    }
  }
}

/** M6: "Close to the X you save" names a graph neighbour the profile likes (≥ 0.3) and really saves (≥ 1). */
export function assertAdjacentGrounded(item: FeedItem, profile: Pick<SignalSummary, "categoryAffinity" | "saved">): void {
  const e = item.explanation;
  if (!e || e.term !== "adjacent" || e.text === "A little outside your usual") return;
  const phrase = /^Close to the (.+) you save$/.exec(e.text)?.[1];
  const named = CATEGORIES.find((c) => rankingConfig.adjacency.phrases[c] === phrase);
  expect(named).toBeDefined();
  expect(neighbours(item.candidate.category)).toContain(named);
  expect(profile.categoryAffinity[named!]).toBeGreaterThanOrEqual(0.3);
  expect(profile.saved.category[named!]).toBeGreaterThanOrEqual(1);
}
