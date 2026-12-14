"use client";

import { Chip } from "@/components/Chip";
import { Icon } from "@/components/Icon";
import styles from "./MoreFiltersChip.module.css";

/** The quick-filter row's "More" chip: a fixed-width badge (count, or a chevron at 0), so it never resizes. */
export function MoreFiltersChip({ count, onClick }: { count: number; onClick(): void }) {
  return (
    <Chip
      active={count > 0}
      aria-haspopup="dialog"
      aria-label={count > 0 ? `More filters, ${count} on` : "More filters"}
      data-testid="more-filters"
      onClick={onClick}
    >
      More
      <span className={styles.badge} aria-hidden="true" data-count={count > 0 || undefined}>
        {count > 0 ? count : <Icon name="chevron-down" size={16} />}
      </span>
    </Chip>
  );
}
