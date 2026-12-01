"use client";

import Link from "next/link";
import { ConfidenceText } from "@/components/ConfidenceText";
import { SaveButton } from "@/components/SaveButton";
import { EventMedia } from "@/components/feed/EventMedia";
import { snapshotOf } from "@/components/feed/FeedActions";
import type { Horizon } from "@/lib/contracts";
import type { WalkEstimate } from "@/lib/geo/distance";
import { posterWord } from "@/lib/format/labels";
import { formatPrice } from "@/lib/format/price";
import { formatSlot, slotsSummary } from "@/lib/format/time";
import type { MapEvent } from "@/lib/map/events";
import type { SaveSnapshot } from "@/lib/store/saves";
import styles from "./MapContent.module.css";

export interface MapEventViewProps {
  event: MapEvent;
  href: string;
  now: Date;
  horizon: Horizon;
  walk: WalkEstimate | null;
  saved: boolean;
  onToggleSave(snapshot: SaveSnapshot): void;
}

export function whenText(event: MapEvent, now: Date, horizon: Horizon): string {
  const c = event.candidate;
  const multi = c && c.slotCount > 1 ? slotsSummary(c, now, horizon) : null;
  if (multi) return multi;
  return event.slot ? formatSlot(event.slot, now) : "No upcoming date listed";
}

const where = (e: MapEvent) => e.venue ?? e.neighbourhood ?? "Toronto";

/** "≈ 12 min walk" without the "≈": ConfidenceText adds it for estimates. */
const bare = (label: string) => label.replace(/^≈\s*/, "");

function Walk({ walk }: { walk: WalkEstimate | null }) {
  return walk ? <ConfidenceText state="estimated">{bare(walk.label)}</ConfidenceText> : null;
}

function Price({ event }: { event: MapEvent }) {
  const p = formatPrice(event.price);
  return <ConfidenceText state={p.confidence}>{p.text}</ConfidenceText>;
}

function Media({ event, now }: { event: MapEvent; now: Date }) {
  return (
    <EventMedia
      id={event.id}
      title={event.title}
      category={event.category}
      image={event.image}
      sources={event.sources}
      word={posterWord({ title: event.title, category: event.category, subcategories: event.candidate?.subcategories ?? [] })}
      venue={where(event)}
      date={event.slot ? formatSlot(event.slot, now) : ""}
      size="thumb"
    />
  );
}

function Save({ event, saved, onToggleSave }: Pick<MapEventViewProps, "event" | "saved" | "onToggleSave">) {
  return (
    <SaveButton
      title={event.title}
      saved={saved}
      onSavedChange={() => onToggleSave(snapshotOf({ ...event, next: event.slot }))}
    />
  );
}

/**
 * Map preview card (DESIGN_SYSTEM §6): 96 px square image, title, time, walk, price. Fixed 216 px.
 * No parking line: there is no parking data yet (M5), and nothing is ever guessed.
 */
export function MapPreviewCard({ event, href, now, horizon, walk, saved, onToggleSave, selected }: MapEventViewProps & { selected: boolean }) {
  return (
    <article className={styles.card} data-event-id={event.id} data-selected={selected || undefined}>
      <div className={styles.cardTop}>
        <div className={styles.cardMedia}>
          <Media event={event} now={now} />
        </div>
        <div className={styles.cardText}>
          <h3 className={styles.cardTitle}>
            <Link href={href} className={styles.stretched}>
              {event.title}
            </Link>
          </h3>
          <p className={`${styles.meta} ${styles.oneLine}`}>{where(event)}</p>
        </div>
      </div>
      <div className={styles.cardBottom}>
        <div className={styles.cardMeta}>
          <p className={`${styles.meta} ${styles.oneLine}`}>{whenText(event, now, horizon)}</p>
          <p className={`${styles.meta} ${styles.oneLine}`}>
            {walk ? (
              <>
                <Walk walk={walk} />
                {" · "}
              </>
            ) : null}
            <Price event={event} />
          </p>
        </div>
        <div className={styles.save}>
          <Save event={event} saved={saved} onToggleSave={onToggleSave} />
        </div>
      </div>
    </article>
  );
}

/** "Title, time, about 12 min walk, Neighbourhood": what VoiceOver reads for a list row (UX §3.3). */
export function rowName(event: MapEvent, when: string, walk: WalkEstimate | null): string {
  const parts = [event.title, when];
  if (walk) parts.push(walk.label.replace(/^≈\s*/, "about "));
  parts.push(event.neighbourhood ?? event.venue ?? "Toronto");
  return parts.join(", ");
}

/** A row in the Expanded list: 64 px thumb, title, time · place, walk · price, ♡. */
export function MapListRow({ event, href, now, horizon, walk, saved, onToggleSave }: MapEventViewProps) {
  const when = whenText(event, now, horizon);
  return (
    <article className={styles.row} data-event-id={event.id}>
      <div className={styles.rowThumb}>
        <Media event={event} now={now} />
      </div>
      <div className={styles.rowText}>
        <h3 className={styles.rowTitle}>
          <Link href={href} className={styles.stretched} aria-label={rowName(event, when, walk)}>
            {event.title}
          </Link>
        </h3>
        <p className={`${styles.meta} ${styles.oneLine}`}>
          {when} · {where(event)}
        </p>
        <p className={`${styles.meta} ${styles.oneLine}`}>
          {walk ? (
            <>
              <Walk walk={walk} />
              {" · "}
            </>
          ) : null}
          <Price event={event} />
        </p>
      </div>
      <div className={styles.save}>
        <Save event={event} saved={saved} onToggleSave={onToggleSave} />
      </div>
    </article>
  );
}

/** Same geometry as a card, for the Card detent while events load. */
export function MapCardSkeleton() {
  return <div className={`${styles.card} ${styles.skeleton}`} aria-hidden="true" />;
}
