import type { Slot } from "@/lib/contracts";
import { effectiveEnd } from "@/lib/time/horizon";

/**
 * "Has this slot ended?" by the read model's effective end (lib/time/horizon mirrors the
 * database), so the device and the server agree on what "upcoming" means.
 */
export function slotHasEnded(slot: Slot, now: Date): boolean {
  return effectiveEnd(slot) <= now.getTime();
}

export function upcomingSlots(slots: readonly Slot[], now: Date): Slot[] {
  return slots.filter((s) => !slotHasEnded(s, now));
}

/** relativeStart says "in 40 min"; as a label on its own it reads "Starts in 40 min". */
export function startsLabel(relative: string | null): string | null {
  if (!relative) return null;
  return relative.startsWith("in ") ? `Starts ${relative}` : relative;
}
