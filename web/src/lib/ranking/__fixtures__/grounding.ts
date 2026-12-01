import { expect } from "vitest";
import { endsDayLabel, formatClock, relativeStart } from "@/lib/format/time";
import { nextDayBoundary } from "@/lib/time/horizon";
import { rankingConfig } from "../config";
import type { FeedItem } from "../types";

/** Each explanation's fact must match the candidate it sits on. Shared with slate.test.ts. */
export function assertGrounded(item: FeedItem, now: Date, c: number): void {
  const { candidate, slot, explanation } = item;
  if (!explanation) return;
  const text = explanation.text;
  expect(text).not.toMatch(/popular|trending|near|rarely|busy|best-selling/i);
  // A walk is an estimate: it renders only through the estimated style, never as a reason.
  expect(text).not.toMatch(/walk|corner|≈|\bkm\b/i);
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
  }
}
