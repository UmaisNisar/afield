"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./UndoToast.module.css";

/** How long the undo stays offered. Paused while it has keyboard focus or a pointer over it. */
export const UNDO_MS = 8000;

export interface UndoToastProps {
  /** Changes for every new toast (restarts the timer). null = no toast. */
  id: string | null;
  message: string;
  onUndo(): void;
  onDone(): void;
  /** Move keyboard focus to Undo when it appears (the card that had focus is gone). */
  takeFocus: boolean;
}

/**
 * A floating "Hidden · Undo" bar above the capsule. Fixed position: it never moves the page.
 * Announced politely; Undo is a real button.
 */
export function UndoToast({ id, message, onUndo, onDone, takeFocus }: UndoToastProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (id && takeFocus) button.current?.focus();
  }, [id, takeFocus]);

  useEffect(() => {
    if (!id || paused) return;
    const timer = window.setTimeout(onDone, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [id, paused, onDone]);

  return (
    <div className={styles.region} role="status" aria-live="polite" data-undo-toast>
      {id ? (
        <div
          key={id}
          className={styles.toast}
          onPointerEnter={() => setPaused(true)}
          onPointerLeave={() => setPaused(false)}
          onFocus={(e) => setPaused(e.target.matches(":focus-visible"))}
          onBlur={() => setPaused(false)}
        >
          <span className={styles.message}>{message}</span>
          <button ref={button} type="button" className={styles.undo} onClick={onUndo}>
            Undo
          </button>
        </div>
      ) : null}
    </div>
  );
}
