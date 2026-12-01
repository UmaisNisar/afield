import type { ParkingLot, TransitStop } from "@/lib/contracts";
import { walkEstimateFromMetres } from "@/lib/geo/distance";

/*
 * Wording for the "Getting there" travel rows (plan D4, MAP_AND_LOCATION §4–5). Pure, so the exact
 * strings are unit-tested. Which confidence state each line takes is decided by the component:
 * names, lines, capacity and the occupancy average are verified; walks and the 2019 rate are
 * estimated; the none-states are unknown.
 */

export const NO_PARKING = "No Green P lot listed within 600 m";
/*
 * The read model looks for subway/LRT within 2 km but streetcar stops only within 600 m, so "no
 * streetcar stop within 2 km" would claim more than the data checked.
 */
export const NO_TRANSIT = "No subway or LRT station within 2 km, no streetcar stop within 600 m";

/** "Bathurst station · Line 2 Bloor-Danforth" / "Spadina Ave at College St · 510 Spadina streetcar". */
export function stopLabel(stop: TransitStop): string {
  if (stop.mode === "streetcar") {
    const routes = stop.routes.map((r) => r.replace(/\s*streetcars?$/i, ""));
    if (routes.length === 0) return `${stop.name} · streetcar stop`;
    return `${stop.name} · ${routes.join(", ")} ${routes.length === 1 ? "streetcar" : "streetcars"}`;
  }
  const name = /\bstation$/i.test(stop.name) ? stop.name : `${stop.name} station`;
  return stop.routes.length > 0 ? `${name} · ${stop.routes.join(", ")}` : name;
}

/** "6 min walk from the venue" (without "≈": ConfidenceText adds it). Venue → stop or lot. */
export function venueWalk(metres: number): string {
  return `${walkEstimateFromMetres(metres).label.replace(/^≈\s*/, "")} from the venue`;
}

export function lotLabel(lot: ParkingLot): string {
  return `Green P · ${lot.name}`;
}

const count = new Intl.NumberFormat("en-CA");

/** "Garage · 646 spaces" (capacity omitted when unknown). */
export function lotFacts(lot: ParkingLot): string {
  const kind = lot.kind === "garage" ? "Garage" : "Surface lot";
  if (lot.capacity === null) return kind;
  return `${kind} · ${count.format(lot.capacity)} ${lot.capacity === 1 ? "space" : "spaces"}`;
}

/** "Usually ~16 % full at peak (2026 Q3 average)": an average, never live. null = no figure. */
export function peakLine(lot: ParkingLot): string | null {
  if (lot.peakPct === null) return null;
  return `Usually ~${lot.peakPct} % full at peak (${lot.period ?? "recent"} average)`;
}

const UNITS: Record<string, string> = { "half hour": "30 min", hour: "hour", "30 min": "30 min", "30 minutes": "30 min" };

/** "$2.50 / Half Hour" → "$2.50 / 30 min". Anything else is shown as published. */
export function rateText(rate: string): string {
  const m = /^\$\s?(\d{1,3}(?:\.\d{2})?)\s*\/\s*([a-z0-9 ]+?)\s*$/i.exec(rate.trim());
  const unit = m ? UNITS[m[2]!.toLowerCase().replace(/\s+/g, " ")] : undefined;
  return m && unit ? `$${m[1]} / ${unit}` : rate.trim();
}

/** "$2.50 / 30 min · 2019 rate, check signage" (without "≈"). null = no rate, omit the line. */
export function rateLine(lot: ParkingLot): string | null {
  if (!lot.rate) return null;
  return `${rateText(lot.rate)} · ${lot.rateAsOf ? `${lot.rateAsOf} rate` : "old rate"}, check signage`;
}
