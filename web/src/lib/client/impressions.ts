"use client";

/**
 * Impressions (RECOMMENDATION_ENGINE §2): a card counts once it has been ≥ 50 % visible for ≥ 1 s
 * while the page is visible, at most once per event per page session (until a full reload).
 */
import { useEffect, useState } from "react";
import type { Category } from "@/lib/contracts";
import type { SignalFields } from "@/lib/ranking/profile";
import { recordSignal } from "@/lib/store/signals-core";

export interface ImpressionMeta {
  eventId: string;
  category: Category;
  venue: string | null;
  /** M6: the event's fields and the bucket the card was shown in (`signalFields`). */
  fields?: SignalFields;
}

export const IMPRESSION_RATIO = 0.5;
export const IMPRESSION_DWELL_MS = 1000;

/** Event ids already counted on this page. */
const counted = new Set<string>();

interface Tracked {
  meta: ImpressionMeta;
  visible: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface ImpressionTracker {
  track(el: Element | null, meta: ImpressionMeta): void;
  disconnect(): void;
}

export function createImpressionTracker(onImpression: (meta: ImpressionMeta) => void): ImpressionTracker {
  let io: IntersectionObserver | null = null;
  const byEl = new Map<Element, Tracked>();
  const elById = new Map<string, Element>();
  const pendingRemoval = new Set<string>();

  const pageVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

  function stop(t: Tracked) {
    if (t.timer !== null) clearTimeout(t.timer);
    t.timer = null;
  }

  function untrack(el: Element) {
    const t = byEl.get(el);
    if (!t) return;
    stop(t);
    byEl.delete(el);
    if (elById.get(t.meta.eventId) === el) elById.delete(t.meta.eventId);
    io?.unobserve(el);
  }

  function start(el: Element, t: Tracked) {
    if (t.timer !== null) return;
    t.timer = setTimeout(() => {
      t.timer = null;
      if (!counted.has(t.meta.eventId)) {
        counted.add(t.meta.eventId);
        onImpression(t.meta);
      }
      untrack(el);
    }, IMPRESSION_DWELL_MS);
  }

  function onVisibility() {
    for (const [el, t] of byEl) {
      if (t.visible && pageVisible()) start(el, t);
      else stop(t);
    }
  }

  function observer(): IntersectionObserver | null {
    if (io || typeof IntersectionObserver === "undefined") return io;
    io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const t = byEl.get(entry.target);
          if (!t) continue;
          t.visible = entry.isIntersecting && entry.intersectionRatio >= IMPRESSION_RATIO;
          if (t.visible && pageVisible()) start(entry.target, t);
          else stop(t);
        }
      },
      { threshold: [0, IMPRESSION_RATIO] },
    );
    document.addEventListener("visibilitychange", onVisibility);
    return io;
  }

  return {
    track(el, meta) {
      const id = meta.eventId;
      if (el === null) {
        // React detaches an inline ref (null) and re-attaches it on every render. Defer the
        // removal so a re-attach of the same element keeps its running dwell timer.
        pendingRemoval.add(id);
        queueMicrotask(() => {
          if (!pendingRemoval.delete(id)) return;
          const prev = elById.get(id);
          if (prev) untrack(prev);
        });
        return;
      }
      pendingRemoval.delete(id);
      if (counted.has(id)) return;
      const prev = elById.get(id);
      if (prev === el) {
        (byEl.get(el) as Tracked).meta = meta;
        return;
      }
      if (prev) untrack(prev);
      const obs = observer();
      if (!obs) return;
      byEl.set(el, { meta, visible: false, timer: null });
      elById.set(id, el);
      obs.observe(el);
    },
    disconnect() {
      for (const t of byEl.values()) stop(t);
      byEl.clear();
      elById.clear();
      pendingRemoval.clear();
      if (io) {
        io.disconnect();
        io = null;
        document.removeEventListener("visibilitychange", onVisibility);
      }
    },
  };
}

/**
 * Returns a ref-callback helper: `ref={(el) => track(el, { eventId, category, venue, fields })}`.
 * The function is stable for the component's lifetime.
 */
export function useImpressions(): (el: Element | null, meta: ImpressionMeta) => void {
  const [tracker] = useState(() =>
    createImpressionTracker((meta) =>
      recordSignal({ type: "impression", eventId: meta.eventId, category: meta.category, venue: meta.venue, ...meta.fields }),
    ),
  );
  useEffect(() => () => tracker.disconnect(), [tracker]);
  return tracker.track;
}

/** Tests only. */
export function resetImpressionsForTests(): void {
  counted.clear();
}
