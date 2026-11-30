"use client";

import { useRef, type KeyboardEvent } from "react";
import { HORIZONS, type Horizon } from "@/lib/discovery-context";
import styles from "./HorizonTabs.module.css";

export const HORIZON_LABELS: Record<Horizon, string> = {
  today: "Today",
  week: "This week",
  month: "This month",
};

export interface HorizonTabsProps {
  value: Horizon;
  onChange: (horizon: Horizon) => void;
  /** Unique per instance: the inline switch and the compact header's copy both exist in the DOM. */
  idPrefix: string;
  panelId: string;
}

/** ARIA tablist with roving focus: arrows/Home/End move focus and select (automatic activation). */
export function HorizonTabs({ value, onChange, idPrefix, panelId }: HorizonTabsProps) {
  const refs = useRef<Partial<Record<Horizon, HTMLButtonElement | null>>>({});

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = HORIZONS.indexOf(value);
    const last = HORIZONS.length - 1;
    const target =
      e.key === "ArrowRight" ? (i === last ? 0 : i + 1)
      : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (target === null) return;
    e.preventDefault();
    const next = HORIZONS[target] ?? value;
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div role="tablist" aria-label="When" className={styles.tablist} onKeyDown={onKeyDown}>
      {HORIZONS.map((h) => {
        const selected = h === value;
        return (
          <button
            key={h}
            ref={(el) => {
              refs.current[h] = el;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-${h}`}
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            className={styles.tab}
            onClick={() => onChange(h)}
          >
            <span className={styles.label} data-label={HORIZON_LABELS[h]}>
              {HORIZON_LABELS[h]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
