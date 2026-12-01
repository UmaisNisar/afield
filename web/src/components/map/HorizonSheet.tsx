"use client";

import { Sheet } from "@/components/Sheet";
import { HORIZON_LABELS } from "@/components/discover/HorizonTabs";
import { HORIZONS, type Horizon } from "@/lib/discovery-context";
import styles from "./MapContent.module.css";

/** The map's "[Today ▾]" chip opens this: the same three horizons as Discover's tabs. */
export function HorizonSheet({
  open,
  onClose,
  value,
  onChange,
}: {
  open: boolean;
  onClose(): void;
  value: Horizon;
  onChange(horizon: Horizon): void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="When" detent="small">
      <fieldset className={styles.options}>
        <legend className="visually-hidden">Show events for</legend>
        {HORIZONS.map((h) => (
          <label key={h} className={styles.option}>
            <input
              type="radio"
              name="map-horizon"
              className={styles.radio}
              checked={value === h}
              onChange={() => {
                onChange(h);
                onClose();
              }}
            />
            <span>{HORIZON_LABELS[h]}</span>
          </label>
        ))}
      </fieldset>
    </Sheet>
  );
}
