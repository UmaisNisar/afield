import type { Price } from "@/lib/contracts";

/**
 * Price as the source states it (CLAUDE.md hard rule 1: every price renders as verified or
 * unknown, never guessed). `unknown` is not free: it reads "Price not listed".
 */
export interface FormattedPrice {
  text: string;
  confidence: "verified" | "unknown";
}

function money(amount: number, currency: string | null): string {
  const digits = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  if (currency === null || currency === "CAD") return `$${digits}`;
  return `${currency} ${digits}`;
}

export function formatPrice(price: Price): FormattedPrice {
  switch (price.status) {
    case "free":
      return { text: "Free", confidence: "verified" };
    case "pwyc":
      return { text: "Pay what you can", confidence: "verified" };
    case "unknown":
      return { text: "Price not listed", confidence: "unknown" };
    case "paid": {
      const { min, max, currency } = price;
      if (min === null && max === null) return { text: "Paid · price not listed", confidence: "unknown" };
      if (min !== null && max !== null) {
        if (min === max) return { text: money(min, currency), confidence: "verified" };
        // A stated range starting at 0 means some tickets cost nothing; "Up to" avoids a "$0".
        if (min === 0) return { text: `Up to ${money(max, currency)}`, confidence: "verified" };
        return { text: `${money(min, currency)}–${money(max, currency)}`, confidence: "verified" };
      }
      if (min !== null) return { text: `From ${money(min, currency)}`, confidence: "verified" };
      return { text: `Up to ${money(max as number, currency)}`, confidence: "verified" };
    }
  }
}
