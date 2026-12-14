"use client";

import { useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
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
  /** Called once the row has collapsed (swipe or ♡), so nothing below it jumps. */
  onRemove: (saved: SavedEvent) => void;
  /** Just restored by Undo: it opens to its height instead of appearing at once. */
  entering?: boolean;
  onEntered?: () => void;
}

/** A horizontal move this long (px) decides a swipe before a vertical one can become a scroll. */
const SLOP_PX = 10;
/** Released past this share of the row's width (capped in px), a swipe removes. */
const COMMIT_SHARE = 0.35;
const COMMIT_MAX_PX = 120;
/** If transitionend never comes (tab hidden, transitions off), the removal still happens. */
const LEAVE_FALLBACK_MS = 1000;

function timeText(s: SavedEvent, now: Date, upcoming: boolean): string {
  const slot = s.next;
  if (!slot) return "No upcoming dates";
  if (!upcoming) return formatSlot(slot, now);
  if (Date.parse(slot.start) <= now.getTime()) return startsLabel(relativeStart(slot, now)) ?? "On now";
  if (slot.allDay) return "All day";
  return formatClock(new Date(slot.start));
}

export function SavedRow({ saved, query, now, upcoming, change, onRemove, entering = false, onEntered }: SavedRowProps) {
  const rowRef = useRef<HTMLLIElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; dx: number; swiping: boolean } | null>(null);
  const swiped = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const [dx, setDx] = useState(0);
  const [swiping, setSwiping] = useState(false);

  // Collapse in place (height and opacity; a fade only under Reduce Motion), then remove.
  const leave = () => {
    const row = rowRef.current;
    if (leaving || !row) return;
    setLeaving(true);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      row.removeEventListener("transitionend", onEnd);
      window.clearTimeout(timer);
      onRemove(saved);
    };
    const onEnd = (e: TransitionEvent) => {
      if (e.target === row) finish();
    };
    row.addEventListener("transitionend", onEnd);
    const timer = window.setTimeout(finish, LEAVE_FALLBACK_MS);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (leaving || !e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    swiped.current = false; // a touch swipe is followed by no click: don't let it swallow a later tap
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, swiping: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const mx = e.clientX - d.x;
    if (!d.swiping) {
      const my = e.clientY - d.y;
      if (Math.abs(mx) < SLOP_PX && Math.abs(my) < SLOP_PX) return;
      // Vertical (a scroll) or rightward: not ours.
      if (Math.abs(my) >= Math.abs(mx) || mx > 0) {
        drag.current = null;
        return;
      }
      d.swiping = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setSwiping(true);
    }
    d.dx = Math.min(0, mx);
    setDx(d.dx);
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.swiping) return;
    setSwiping(false);
    swiped.current = true; // the click that follows a mouse drag must not open the event
    const width = e.currentTarget.offsetWidth;
    if (!cancelled && d.dx <= -Math.min(COMMIT_MAX_PX, width * COMMIT_SHARE)) leave();
    else setDx(0);
  };

  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (!swiped.current) return;
    swiped.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const href = `/e/${encodeURIComponent(saved.id)}/${encodeURIComponent(saved.slug)}${query ? `?${query}` : ""}`;
  const status = statusLine(saved);
  const changed = change ? changeLine(change, (iso) => formatClock(new Date(iso)), (iso) => formatDayHeading(new Date(iso))) : null;
  const meta = [timeText(saved, now, upcoming), saved.venue].filter(Boolean).join(" · ");

  return (
    <li
      ref={rowRef}
      className={styles.row}
      data-saved-id={saved.id}
      data-leaving={leaving || undefined}
      data-swiping={swiping || dx < 0 || undefined}
      data-entering={entering || undefined}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) onEntered?.();
      }}
    >
      <div className={styles.rowClip}>
        <span className={styles.removeLayer} aria-hidden="true">
          Remove
        </span>
        <div
          className={styles.swipe}
          style={{ "--dx": `${dx}px` } as CSSProperties}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, false)}
          onPointerCancel={(e) => endDrag(e, true)}
          onClickCapture={onClickCapture}
          onDragStart={(e) => e.preventDefault()}
        >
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
            save={<SaveButton title={saved.title} saved onSavedChange={leave} />}
          />
        </div>
      </div>
    </li>
  );
}
