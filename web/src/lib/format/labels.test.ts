import { describe, expect, it } from "vitest";
import { CATEGORIES } from "@/lib/contracts";
import { weekReal } from "@/lib/ranking/__fixtures__/make";
import { accessibilityLabel, bookingLabel, categoryLabel, posterWord } from "./labels";

describe("labels", () => {
  it("every category has a family name", () => {
    for (const c of CATEGORIES) expect(categoryLabel(c)).toMatch(/^[A-Z]/);
    expect(categoryLabel("music-nightlife")).toBe("Music & nightlife");
  });

  it.each([
    [{ title: "Jazz at the Columbus Centre", category: "music-nightlife", subcategories: ["music"] }, "Jazz"],
    [{ title: "Chess Club", category: "community-culture", subcategories: ["games-and-sports"] }, "Chess"],
    [{ title: "Evergreen Brick Works Winter Market", category: "food-markets", subcategories: [] }, "Market"],
    [{ title: "Caroline's Choir Night", category: "music-nightlife", subcategories: [] }, "Choir"], // not "Carols"
    [{ title: "Monthly meetup", category: "learn-make", subcategories: ["book-clubs"] }, "Book club"],
    [{ title: "Poe lecture", category: "learn-make", subcategories: ["author-talks-and-lectures"] }, "Talk"],
    [{ title: "Henna", category: "learn-make", subcategories: ["crafts-and-hobbies"] }, "Workshop"],
    [{ title: "Untitled", category: "arts-exhibitions", subcategories: ["arts-exhibits"] }, "Gallery"],
    [{ title: "Untitled", category: "outdoors-active", subcategories: [] }, "Outdoors"],
  ] as const)("posterWord(%o) → %s", (c, word) => {
    expect(posterWord({ ...c, subcategories: [...c.subcategories] })).toBe(word);
  });

  it("gives every real event a short word", () => {
    for (const c of weekReal.candidates) expect(posterWord(c).length).toBeLessThanOrEqual(12);
  });

  it("labels known codes and stays silent on unknown ones", () => {
    expect(accessibilityLabel("accessible_washroom")).toBe("Accessible washroom");
    expect(accessibilityLabel("step_free")).toBeNull();
    expect(bookingLabel("required")).toBe("Booking required");
    expect(bookingLabel("none")).toBe("No booking needed");
    expect(bookingLabel("maybe")).toBeNull();
  });
});
