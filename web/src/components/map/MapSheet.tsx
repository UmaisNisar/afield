"use client";

import { useRef, type PointerEvent, type ReactNode, type RefObject } from "react";
import { clampVisible, nextDetentUp, snapDetent, type DetentHeights } from "@/lib/map/sheet";
import type { Detent } from "@/lib/map/session";
import styles from "./MapChrome.module.css";
import content from "./MapContent.module.css";

/** Movement (px) below which a press on the handle is a tap, not a drag. */
const TAP_SLOP = 6;

export interface MapSheetProps {
  detent: Detent;
  /** Detents the sheet may rest at (Card only when the carousel has something). */
  allowed: readonly Detent[];
  onDetent(detent: Detent): void;
  /** The screen root: carries --attrib-lift so the map credit rides on the sheet's edge mid-drag. */
  screenRef: RefObject<HTMLDivElement | null>;
  /** Count, horizon and the List view control (Peek and Expanded). */
  header: ReactNode;
  /** The viewport list (Expanded). */
  list: ReactNode;
  /** The Card carousel. */
  carousel: ReactNode;
}

/**
 * The map's bottom sheet (UX_DESIGN §3.3): one fixed-height element moved by transform between
 * three fixed detents, never sized by its content; the list scrolls inside. Drag the handle or the
 * header to move it; it snaps to the nearest allowed detent, carried a little by the fling.
 */
export function MapSheet({ detent, allowed, onDetent, screenRef, header, list, carousel }: MapSheetProps) {
  const sheetRef = useRef<HTMLElement>(null);
  const probes = useRef<Partial<Record<Detent, HTMLSpanElement | null>>>({});
  const drag = useRef<{
    id: number;
    startY: number;
    start: number;
    heights: DetentHeights;
    visible: number;
    lastY: number;
    lastT: number;
    velocity: number;
    moved: boolean;
  } | null>(null);

  // The click that follows a drag released on the handle must not step the sheet again.
  const suppressClick = useRef(false);

  const measure = (): DetentHeights => ({
    peek: probes.current.peek?.offsetHeight ?? 0,
    card: probes.current.card?.offsetHeight ?? 0,
    expanded: probes.current.expanded?.offsetHeight ?? 0,
  });

  const paint = (visible: number, heights: DetentHeights) => {
    const sheet = sheetRef.current;
    if (sheet) sheet.style.transform = `translateY(${heights.expanded - visible}px)`;
    screenRef.current?.style.setProperty("--attrib-lift", `${visible}px`);
  };

  const release = () => {
    sheetRef.current?.style.removeProperty("transform");
    sheetRef.current?.removeAttribute("data-dragging");
    screenRef.current?.style.removeProperty("--attrib-lift");
    screenRef.current?.removeAttribute("data-dragging");
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    // Buttons and links in the header keep their own taps; the handle is the one draggable button.
    if (target.closest("a, button:not([data-handle]), input")) return;
    const heights = measure();
    drag.current = {
      id: e.pointerId,
      startY: e.clientY,
      start: heights[detent],
      heights,
      visible: heights[detent],
      lastY: e.clientY,
      lastT: e.timeStamp,
      velocity: 0,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dy) < TAP_SLOP) return;
    if (!d.moved) {
      d.moved = true;
      sheetRef.current?.setAttribute("data-dragging", "");
      screenRef.current?.setAttribute("data-dragging", "");
    }
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.velocity = (e.clientY - d.lastY) / dt;
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    d.visible = clampVisible(d.start - dy, d.heights, allowed);
    paint(d.visible, d.heights);
  };

  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) {
      // A tap on the header (not on its buttons): one step up, or back down from Expanded.
      if (!(e.target as Element).closest("[data-handle]")) onDetent(detent === "expanded" ? "peek" : nextDetentUp(detent, allowed));
      return;
    }
    const next = snapDetent(d.visible, d.velocity, d.heights, allowed);
    suppressClick.current = true;
    requestAnimationFrame(() => {
      suppressClick.current = false;
    });
    release();
    onDetent(next);
  };

  const onPointerCancel = (e: PointerEvent<HTMLElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    release();
  };

  const dragProps = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
  const expanded = detent === "expanded";
  const showCard = detent === "card";
  const handleLabel = expanded ? "Show the map" : "Show more";

  return (
    <section
      ref={sheetRef}
      className={`glass ${styles.sheet}`}
      data-detent={detent}
      data-testid="map-sheet"
      aria-label="Events on the map"
    >
      {/* Heights of the three detents, from CSS (the one source), read when a drag starts. */}
      {(["peek", "card", "expanded"] as const).map((d) => (
        <span
          key={d}
          ref={(el) => {
            probes.current[d] = el;
          }}
          className={content.probe}
          style={{ height: `var(--map-${d})` }}
          aria-hidden="true"
        />
      ))}
      <button
        type="button"
        className={styles.handle}
        data-handle=""
        aria-label={handleLabel}
        onClick={() => {
          // A keyboard press, or a tap that never became a drag.
          if (suppressClick.current) return;
          onDetent(expanded ? "peek" : nextDetentUp(detent, allowed));
        }}
        {...dragProps}
      >
        <span className={styles.grabber} />
      </button>
      <div className={content.layers}>
        <div className={content.layer} data-shown={!showCard || undefined} inert={showCard}>
          <div className={styles.header} {...dragProps}>
            {header}
          </div>
          <div className={content.listWrap} inert={!expanded} aria-hidden={expanded ? undefined : true}>
            {list}
          </div>
        </div>
        <div className={content.layer} data-shown={showCard || undefined} inert={!showCard}>
          {carousel}
        </div>
      </div>
    </section>
  );
}
