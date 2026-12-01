"use client";

import { RowCard } from "@/components/cards/Cards";
import { PosterFallback, familyOf } from "@/components/PosterFallback";
import { SaveButton } from "@/components/SaveButton";
import type { SavedEvent } from "@/lib/contracts";
import { posterWord } from "@/lib/format/labels";
import { formatClock, formatDayHeading, formatSlot, relativeStart } from "@/lib/format/time";
import { startsLabel } from "@/components/detail/slots";
import { changeLine, statusLine, type SlotChange } from "./savedModel";
import styles from "./Saved.module.css";

export interface SavedRowProps {
  saved: SavedEvent;
  /** The query string to carry (DiscoveryContext), "" for none. */
  query: string;
  now: Date;
  /** Upcoming rows sit under a day heading, so they show the time only. */
  upcoming: boolean;
  change: SlotChange | undefined;
  onRemove: (saved: SavedEvent) => void;
}

function timeText(s: SavedEvent, now: Date, upcoming: boolean): string {
  const slot = s.next;
  if (!slot) return "No upcoming dates";
  if (!upcoming) return formatSlot(slot, now);
  if (Date.parse(slot.start) <= now.getTime()) return startsLabel(relativeStart(slot, now)) ?? "On now";
  if (slot.allDay) return "All day";
  return formatClock(new Date(slot.start));
}

export function SavedRow({ saved, query, now, upcoming, change, onRemove }: SavedRowProps) {
  const href = `/e/${encodeURIComponent(saved.id)}/${encodeURIComponent(saved.slug)}${query ? `?${query}` : ""}`;
  const status = statusLine(saved);
  const changed = change ? changeLine(change, (iso) => formatClock(new Date(iso)), (iso) => formatDayHeading(new Date(iso))) : null;
  const meta = [timeText(saved, now, upcoming), saved.venue].filter(Boolean).join(" · ");

  return (
    <li>
      <RowCard
        href={href}
        title={saved.title}
        thumb={
          <PosterFallback
            category={familyOf(saved.category)}
            word={posterWord({ title: saved.title, category: saved.category, subcategories: [] })}
            venue=""
            date=""
            size="thumb"
            seed={saved.id}
          />
        }
        meta={
          <>
            {meta}
            {status || changed ? (
              <span className={styles.status} data-testid="saved-status">
                {[status, changed].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </>
        }
        save={<SaveButton title={saved.title} saved onSavedChange={() => onRemove(saved)} />}
      />
    </li>
  );
}
