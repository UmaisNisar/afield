"use client";

import { useEffect, useId, useRef, type PointerEvent, type ReactNode } from "react";
import { Icon } from "./Icon";
import styles from "./Sheet.module.css";

export type SheetDetent = "small" | "medium" | "large";

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Fixed height (DESIGN_SYSTEM tokens --sheet-*). Content scrolls inside; the sheet never resizes. */
  detent?: SheetDetent;
  /** Optional control beside Close in the header (e.g. Surprise's Shuffle), always in view. */
  action?: ReactNode;
  children: ReactNode;
}

/** Distance (px) a downward drag on the handle must travel before release closes the sheet. */
const SWIPE_CLOSE_PX = 80;

/**
 * Bottom sheet on a native modal <dialog>: the page behind becomes inert (focus stays inside),
 * Escape closes it, focus returns to the opener. Swipe down on the handle area to close.
 */
export function Sheet({ open, onClose, title, detent = "small", action, children }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const drag = useRef<{ id: number; startY: number; dy: number } | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.style.removeProperty("--drag");
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return; // let the close button click
    drag.current = { id: e.pointerId, startY: e.clientY, dy: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
    ref.current?.setAttribute("data-dragging", "");
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    d.dy = Math.max(0, e.clientY - d.startY);
    ref.current?.style.setProperty("--drag", `${d.dy}px`);
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    ref.current?.removeAttribute("data-dragging");
    if (d.dy > SWIPE_CLOSE_PX) onClose();
    else ref.current?.style.removeProperty("--drag");
  };

  return (
    <dialog
      ref={ref}
      className={styles.sheet}
      data-detent={detent}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault(); // keep React state as the source of truth
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose(); // a click on the backdrop
      }}
    >
      <div
        className={styles.handleArea}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span className={styles.grabber} aria-hidden="true" />
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          <div className={styles.headerEnd}>
            {action}
            <button type="button" className={styles.close} onClick={onClose} aria-label="Close">
              <Icon name="close" size={20} />
            </button>
          </div>
        </div>
      </div>
      <div className={styles.body}>{children}</div>
    </dialog>
  );
}
