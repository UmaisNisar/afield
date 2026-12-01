"use client";

import { formatVerified } from "@/lib/format/time";
import { useNow } from "./useNow";
import styles from "./Detail.module.css";

/** "Checked 2 h ago": when ingestion last saw the event at its source. Ticks with the clock. */
export function VerifiedLine({ verifiedAt, renderedAt }: { verifiedAt: string; renderedAt: string }) {
  const now = useNow(renderedAt, 60_000);
  const text = formatVerified(verifiedAt, now);
  return text ? <p className={styles.muted}>{text}</p> : null;
}
