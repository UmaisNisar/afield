"use client";

import { useEffect, useRef } from "react";
import styles from "./Toast.module.css";

export interface ToastMessage {
  /** Changes with every new message, so the same text twice still restarts the timer. */
  id: number;
  text: string;
  action?: { label: string; onClick: () => void };
}

export interface ToastProps {
  message: ToastMessage | null;
  onDismiss: () => void;
  /** How long the toast stays, in ms. An action gets time to be reached by keyboard. */
  duration?: number;
}

/**
 * A fixed-position toast above the nav capsule. It overlays content (never pushes it), and the
 * live region is always mounted so screen readers hear each message.
 */
export function Toast({ message, onDismiss, duration = 6000 }: ToastProps) {
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => dismiss.current(), duration);
    return () => window.clearTimeout(timer);
  }, [message, duration]);

  return (
    <div className={styles.region} role="status" aria-live="polite">
      {message ? (
        <div className={styles.toast} key={message.id}>
          <span className={styles.text}>{message.text}</span>
          {message.action ? (
            <button
              type="button"
              className={styles.action}
              onClick={() => {
                message.action?.onClick();
                dismiss.current();
              }}
            >
              {message.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
