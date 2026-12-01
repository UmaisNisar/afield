"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./MapContent.module.css";

/** Quiet time after the last scroll event before a swipe counts as settled. */
const SETTLE_MS = 120;

export interface MapCarouselProps {
  ids: readonly string[];
  /** The card to bring into view; `nonce` changes to ask again for the same id (0 = restore, no animation). */
  scrollTo: { id: string; nonce: number } | null;
  /** A swipe came to rest on this card. */
  onSettle(id: string): void;
  renderCard(id: string): ReactNode;
  reducedMotion: boolean;
}

/**
 * The Card detent's horizontal carousel (UX_DESIGN §3.3): scroll-snapped cards; when a swipe
 * settles, the screen selects that card's event and pans the map to it (zoom unchanged).
 */
export function MapCarousel({ ids, scrollTo, onSettle, renderCard, reducedMotion }: MapCarouselProps) {
  const ref = useRef<HTMLUListElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useRef(onSettle);
  useEffect(() => {
    settle.current = onSettle;
  });

  useEffect(() => {
    const list = ref.current;
    if (!scrollTo || !list) return;
    const item = list.querySelector<HTMLElement>(`[data-carousel-id="${CSS.escape(scrollTo.id)}"]`);
    if (!item) return;
    const padding = parseFloat(getComputedStyle(list).paddingLeft) || 0;
    // nonce 0 is a restore on mount: jump, don't animate.
    list.scrollTo({ left: item.offsetLeft - padding, behavior: reducedMotion || scrollTo.nonce === 0 ? "auto" : "smooth" });
  }, [scrollTo, reducedMotion]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const onScroll = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const list = ref.current;
      if (!list) return;
      const padding = parseFloat(getComputedStyle(list).paddingLeft) || 0;
      let best: string | null = null;
      let bestDistance = Infinity;
      for (const item of list.querySelectorAll<HTMLElement>("[data-carousel-id]")) {
        const distance = Math.abs(item.offsetLeft - padding - list.scrollLeft);
        if (distance < bestDistance) {
          best = item.dataset.carouselId ?? null;
          bestDistance = distance;
        }
      }
      if (best) settle.current(best);
    }, SETTLE_MS);
  };

  return (
    <ul ref={ref} className={styles.carousel} onScroll={onScroll} aria-label="Selected events" data-testid="map-carousel">
      {ids.map((id) => (
        <li key={id} data-carousel-id={id}>
          {renderCard(id)}
        </li>
      ))}
    </ul>
  );
}
