"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import type { SignalEvent } from "@/lib/contracts";
import { recordSignal } from "@/lib/store/signals";

/** Everything a detail-page signal records about the event (M6: with `signalFields`, no bucket). */
export type EventSignal = Omit<SignalEvent, "type" | "at">;

/** RECOMMENDATION_ENGINE / contracts: "view_long" = detail open (and visible) for ≥ 15 s. */
export const VIEW_LONG_MS = 15_000;

/**
 * Records "view" when the detail opens and "view_long" after 15 s of visible time (a hidden tab
 * doesn't count). Leaving before then records nothing more. Renders nothing.
 */
export function DetailSignals({ signal }: { signal: EventSignal }) {
  const viewed = useRef<string | null>(null); // StrictMode re-runs effects: record one view per event
  const eventId = signal.eventId;
  const record = useEffectEvent((type: "view" | "view_long") => recordSignal({ type, ...signal }));

  useEffect(() => {
    if (viewed.current !== eventId) {
      viewed.current = eventId;
      record("view");
    }

    let visibleMs = 0;
    let since: number | null = document.visibilityState === "visible" ? performance.now() : null;
    let timer: number | undefined;
    let done = false;

    const fire = () => {
      done = true;
      record("view_long");
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (since !== null && !done) timer = window.setTimeout(fire, Math.max(0, VIEW_LONG_MS - visibleMs));
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        since = performance.now();
      } else if (since !== null) {
        visibleMs += performance.now() - since;
        since = null;
      }
      schedule();
    };

    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [eventId]);

  return null;
}
