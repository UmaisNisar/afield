"use client";

import { recordSignal } from "@/lib/store/signals";
import { DetailIcon } from "./DetailIcon";
import type { EventSignal } from "./DetailSignals";
import styles from "./Detail.module.css";

export interface PrimaryActionProps {
  signal: EventSignal;
  /** https only (validated on the server). */
  href: string;
  label: string;
}

/** "Get tickets" / "View on {source}": opens the source in a new tab and records link_out. */
export function PrimaryAction({ signal, href, label }: PrimaryActionProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={styles.primary}
      onClick={() => recordSignal({ type: "link_out", ...signal })}
    >
      {label}
      <DetailIcon name="external" />
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
