import { describe, expect, it } from "vitest";
import { emptyText, slotLabel } from "./labels";

describe("Surprise slot labels", () => {
  it("calls the first slot 'Close by' only with an origin; without one it is 'Downtown'", () => {
    expect(slotLabel("close-by", true)).toBe("Close by");
    expect(slotLabel("close-by", false)).toBe("Downtown");
    expect(slotLabel("different", false)).toBe("Something different");
    expect(slotLabel("worth-the-trip", false)).toBe("Worth the trip");
  });

  it("an empty first slot says downtown without an origin, and says why it is empty", () => {
    const day = { night: false, seen: false };
    expect(emptyText("close-by", { ...day, hasOrigin: false })).toBe("Nothing downtown in the next few hours");
    expect(emptyText("close-by", { ...day, hasOrigin: true })).toBe("Nothing close by in the next few hours");
    expect(emptyText("close-by", { hasOrigin: false, night: true, seen: false })).toBe("No nightlife downtown at this hour");
    expect(emptyText("close-by", { hasOrigin: false, night: false, seen: true })).toBe("No new pick downtown this session");
    expect(emptyText("worth-the-trip", { hasOrigin: false, night: false, seen: true })).toBe("No new standout pick this session");
  });
});
