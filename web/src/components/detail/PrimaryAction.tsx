"use client";

import type { Category } from "@/lib/contracts";
import { recordSignal } from "@/lib/store/signals";
import { DetailIcon } from "./DetailIcon";
import styles from "./Detail.module.css";

export interface PrimaryActionProps {
  eventId: string;
  category: Category;
  venue: string | null;
  /** https only (validated on the server). */
  href: string;
  label: string;
}

/** "Get tickets" / "View on {source}": opens the source in a new tab and records link_out. */
export function PrimaryAction({ eventId, category, venue, href, label }: PrimaryActionProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={styles.primary}
      onClick={() => recordSignal({ type: "link_out", eventId, category, venue })}
    >
      {label}
      <DetailIcon name="external" />
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
