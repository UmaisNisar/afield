"use client";

import { useId, useState } from "react";
import type { Slot } from "@/lib/contracts";
import { formatSlot, relativeStart } from "@/lib/format/time";
import { DetailIcon } from "./DetailIcon";
import { buildIcs, icsFileName } from "./ics";
import { startsLabel, upcomingSlots } from "./slots";
import { useNow } from "./useNow";
import styles from "./Detail.module.css";

const FIRST_SLOTS = 5;

export interface WhenSectionProps {
  eventId: string;
  slug: string;
  title: string;
  slots: Slot[];
  /** Venue and address joined, for the calendar entry. */
  location: string | null;
  /** Cancelled or postponed: no "Add to calendar". */
  canAddToCalendar: boolean;
  renderedAt: string;
}

function downloadIcs(props: WhenSectionProps, slot: Slot) {
  const url = `${window.location.origin}/e/${encodeURIComponent(props.eventId)}/${encodeURIComponent(props.slug)}`;
  const ics = buildIcs({ eventId: props.eventId, title: props.title, slot, location: props.location, url, now: new Date() });
  const href = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = href;
  a.download = icsFileName(props.title);
  document.body.append(a);
  a.click();
  a.remove();
  // Revoke after the browser has taken the file; revoking at once can cancel the download.
  window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

/** When: every upcoming slot (5, then "Show all"), the next one's relative start, .ics per slot. */
export function WhenSection(props: WhenSectionProps) {
  const now = useNow(props.renderedAt);
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  const upcoming = upcomingSlots(props.slots, now);
  const visible = showAll ? upcoming : upcoming.slice(0, FIRST_SLOTS);
  const first = upcoming[0];
  const relative = first ? startsLabel(relativeStart(first, now)) : null;

  return (
    <section className={styles.section} aria-labelledby={`${listId}-h`}>
      <h2 id={`${listId}-h`} className={styles.sectionLabel}>
        When
      </h2>
      {upcoming.length === 0 ? (
        <p className={styles.muted}>No upcoming dates</p>
      ) : (
        <>
          <ul id={listId} className={styles.slots}>
            {visible.map((slot, i) => {
              const text = formatSlot(slot, now);
              return (
                <li key={slot.start} className={styles.slot}>
                  {/* Inline, so the relative time appearing after hydration never adds a line. */}
                  <p className={styles.slotText}>
                    {text}
                    {i === 0 && relative ? <span className={styles.relative}>{relative}</span> : null}
                  </p>
                  {props.canAddToCalendar ? (
                    <button
                      type="button"
                      className={styles.slotAction}
                      aria-label={`Add ${text} to calendar`}
                      title="Add to calendar"
                      onClick={() => downloadIcs(props, slot)}
                    >
                      <DetailIcon name="calendar" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {upcoming.length > FIRST_SLOTS ? (
            <button
              type="button"
              className={styles.textButton}
              aria-expanded={showAll}
              aria-controls={listId}
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? "Show fewer dates" : `Show all ${upcoming.length} dates`}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
