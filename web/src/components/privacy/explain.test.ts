import { describe, expect, it } from "vitest";
import { CATEGORIES, type Category } from "@/lib/contracts";
import { joinWords, topCategories } from "./explain";

const none = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;

describe("topCategories", () => {
  const affinity = { ...none, "music-nightlife": 0.6, "food-markets": 0.2, "learn-make": -0.4, family: 0.4 };

  it("says nothing below c = 0.5 (evidence 12.5)", () => {
    expect(topCategories(affinity, 12)).toBeNull();
  });

  it("names positive categories, strongest first, at c ≥ 0.5", () => {
    expect(topCategories(affinity, 12.5)).toEqual(["music-nightlife", "family", "food-markets"]);
    expect(topCategories(affinity, 40, 2)).toEqual(["music-nightlife", "family"]);
  });

  it("says nothing when no category leans positive", () => {
    expect(topCategories({ ...none, "learn-make": -0.3 }, 30)).toBeNull();
  });
});

describe("joinWords", () => {
  it("joins with commas and a final and", () => {
    expect(joinWords(["a"])).toBe("a");
    expect(joinWords(["a", "b"])).toBe("a and b");
    expect(joinWords(["a", "b", "c"])).toBe("a, b and c");
  });
});
