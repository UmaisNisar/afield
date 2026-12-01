import { describe, expect, it } from "vitest";
import type { Price } from "@/lib/contracts";
import { formatPrice } from "./price";

const p = (status: Price["status"], min: number | null = null, max: number | null = null, currency: string | null = "CAD"): Price => ({
  status,
  min,
  max,
  currency,
});

describe("formatPrice", () => {
  it.each([
    [p("free"), "Free", "verified"],
    [p("pwyc"), "Pay what you can", "verified"],
    [p("unknown"), "Price not listed", "unknown"],
    [p("paid", 25, 25), "$25", "verified"],
    [p("paid", 25, 60), "$25–$60", "verified"],
    [p("paid", 25, null), "From $25", "verified"],
    [p("paid", null, 60), "Up to $60", "verified"],
    [p("paid", 0, 30), "Up to $30", "verified"],
    [p("paid", 34.25, 34.25), "$34.25", "verified"],
    [p("paid", 20, 20, "USD"), "USD 20", "verified"],
    [p("paid", null, null), "Paid · price not listed", "unknown"],
  ])("%o → %s (%s)", (price, text, confidence) => {
    expect(formatPrice(price)).toEqual({ text, confidence });
  });

  it("never renders unknown as free", () => {
    expect(formatPrice(p("unknown")).text).not.toMatch(/free/i);
  });
});
