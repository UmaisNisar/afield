import { describe, expect, it } from "vitest";
import { SOURCE_KEYS, type DisplayImage } from "@/lib/contracts";
import { creditFor } from "./EventMedia";

const image = (over: Partial<DisplayImage>): DisplayImage => ({
  kind: "event",
  url: "https://example.test/a.jpg",
  width: 1200,
  height: 800,
  color: null,
  alt: null,
  credit: null,
  ...over,
});

// Cards and the event detail page share this rule (DESIGN_SYSTEM §7: always credit).
describe("creditFor", () => {
  it("credits an uncredited event image to its source", () => {
    expect(creditFor(image({}), [SOURCE_KEYS.ticketmaster])).toBe("Image: Ticketmaster");
  });

  it("uses the image's own credit first", () => {
    expect(creditFor(image({ kind: "venue", credit: "Photo: Jane Doe, CC BY-SA 4.0" }), [SOURCE_KEYS.city])).toBe(
      "Photo: Jane Doe, CC BY-SA 4.0",
    );
  });

  it("never invents a credit for an uncredited venue photo", () => {
    expect(creditFor(image({ kind: "venue" }), [SOURCE_KEYS.city])).toBeNull();
  });
});
