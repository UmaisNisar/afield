"use client";

import { useRef, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { ConfidenceText } from "@/components/ConfidenceText";
import { SaveButton } from "@/components/SaveButton";
import { FeatureCard, RowCard, StandardCard, TicketCard } from "@/components/cards/Cards";
import type { Candidate, Price, SearchResult, Slot } from "@/lib/contracts";
import type { WalkEstimate } from "@/lib/geo/distance";
import { posterWord } from "@/lib/format/labels";
import { formatPrice } from "@/lib/format/price";
import { formatClock, formatSlot, relativeStart, slotsSummary } from "@/lib/format/time";
import { explanationText } from "@/lib/ranking/explain";
import { signalFields } from "@/lib/ranking/profile";
import type { Bucket, FeedItem } from "@/lib/ranking/types";
import { EventMedia } from "./EventMedia";
import { snapshotOf, useFeedActions, type CardEvent } from "./FeedActions";
import styles from "./feed.module.css";

/** How long a finger must rest on a card before its action sheet opens. */
const LONG_PRESS_MS = 500;
/** Movement (px) that turns a press into a scroll and cancels the long-press. */
const LONG_PRESS_SLOP = 10;

export function PriceText({ price }: { price: Price }) {
  const p = formatPrice(price);
  return <ConfidenceText state={p.confidence}>{p.text}</ConfidenceText>;
}

/**
 * "≈ 12 min walk" in the estimated style (ConfidenceText adds the "≈"). Cards put it on a line
 * that exists with or without it (one line, ellipsed), so nothing moves when an origin arrives.
 */
export function WalkText({ estimate }: { estimate: WalkEstimate | null }) {
  if (!estimate) return null;
  return (
    <span data-testid="walk-estimate">
      <ConfidenceText state="estimated">{estimate.label.replace(/^≈\s*/, "")}</ConfidenceText>
    </span>
  );
}

/** `bucket`: the slate bucket the card was ranked into (its signals record it). */
export function cardEvent(c: Candidate, slot: Slot, bucket?: Bucket): CardEvent {
  return {
    id: c.id,
    title: c.title,
    category: c.category,
    venue: c.venue,
    snapshot: snapshotOf({ ...c, next: slot }),
    fields: signalFields(c, slot, bucket),
  };
}

/**
 * Wraps a card with its secondary actions: long-press (touch) or right-click / the context-menu
 * key opens the action sheet; a "Not for me" button, visible only on keyboard focus, gives
 * keyboard and VoiceOver users the same dismiss. Also tracks impressions.
 */
function CardShell({ event, children }: { event: CardEvent; children: ReactNode }) {
  const { openMenu, dismiss, observe } = useFeedActions();
  const press = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const firedAt = useRef(0);

  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  const open = () => {
    firedAt.current = Date.now();
    openMenu(event);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch" || (e.target as Element).closest("button")) return;
    cancel();
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: setTimeout(open, LONG_PRESS_MS) };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (p && p.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancel();
  };

  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    cancel();
    // Android follows a long-press with its own contextmenu: one sheet, not two.
    if (Date.now() - firedAt.current < 1000) return;
    open();
  };

  // The tap that ends a long-press must not also follow the link.
  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (Date.now() - firedAt.current < 1000) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <div
      ref={observe(event)}
      className={styles.item}
      data-card-id={event.id}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onContextMenu={onContextMenu}
      onClickCapture={onClickCapture}
    >
      {children}
      <button
        type="button"
        className={styles.dismissKey}
        aria-label={`Not for me: ${event.title}`}
        onClick={() => dismiss(event)}
      >
        Not for me
      </button>
    </div>
  );
}

function useWhen(c: Candidate, slot: Slot): string {
  const { now, horizon } = useFeedActions();
  return (c.slotCount > 1 ? slotsSummary(c, now, horizon) : null) ?? formatSlot(slot, now);
}

function Save({ event, onImage }: { event: CardEvent; onImage?: boolean }) {
  const { isSaved, toggleSave } = useFeedActions();
  return (
    <SaveButton
      title={event.title}
      saved={isSaved(event.id)}
      onImage={onImage}
      onSavedChange={() => toggleSave(event.snapshot, event.fields)}
    />
  );
}

const where = (c: { venue: string | null; neighbourhood: string | null }) => c.venue ?? c.neighbourhood;

/** `confidence`: the line states a price fact (a "Free" reason), so it carries its state (DESIGN_SYSTEM §8). */
function Line({ children, className, confidence }: { children: ReactNode; className?: string; confidence?: "verified" }) {
  return (
    <span className={`${styles.line} ${className ?? ""}`} data-meta-row="" data-confidence={confidence}>
      {children}
    </span>
  );
}

/** Joins the parts that exist with " · ". */
function dotted(...parts: Array<ReactNode | null | undefined>): ReactNode[] {
  const present = parts.filter((p) => p !== null && p !== undefined && p !== "");
  return present.flatMap((p, i) => (i === 0 ? [p] : [" · ", p]));
}

function mediaFor(c: Candidate, slot: Slot, now: Date, size: "full" | "word" | "thumb", priority = false) {
  return (
    <EventMedia
      id={c.id}
      title={c.title}
      category={c.category}
      image={c.image}
      sources={c.sources}
      word={posterWord(c)}
      venue={where(c) ?? "Toronto"}
      date={formatSlot(slot, now)}
      size={size}
      priority={priority}
    />
  );
}

export function FeatureItem({ item }: { item: FeedItem }) {
  const { href, now, walk } = useFeedActions();
  const c = item.candidate;
  const event = cardEvent(c, item.slot, item.bucket);
  const when = useWhen(c, item.slot);
  const distance = walk(c);
  return (
    <CardShell event={event}>
      <FeatureCard
        href={href(c.id, c.slug)}
        title={c.title}
        eyebrow={explanationText(item, now) ?? undefined}
      eyebrowConfidence={item.explanation?.term === "price" ? "verified" : undefined}
        meta={
          <>
            <Line>{dotted(when, where(c))}</Line>
            <Line>{dotted(<PriceText key="p" price={c.price} />, distance ? <WalkText key="w" estimate={distance} /> : null)}</Line>
          </>
        }
        media={mediaFor(c, item.slot, now, "word", true)}
        save={<Save event={event} onImage />}
      />
    </CardShell>
  );
}

export function TicketItem({ item }: { item: FeedItem }) {
  const { href, now, walk } = useFeedActions();
  const distance = walk(item.candidate);
  const c = item.candidate;
  const event = cardEvent(c, item.slot, item.bucket);
  const start = new Date(item.slot.start);
  const startsIn = relativeStart(item.slot, now) ?? (item.slot.allDay ? "All day" : `at ${formatClock(start)}`);
  return (
    <CardShell event={event}>
      <TicketCard
        href={href(c.id, c.slug)}
        title={c.title}
        startsIn={startsIn}
        stub={item.slot.allDay ? undefined : formatClock(start)}
        detail={<>{dotted(distance ? <WalkText key="w" estimate={distance} /> : null, where(c), <PriceText key="p" price={c.price} />)}</>}
        save={<Save event={event} />}
      />
    </CardShell>
  );
}

export function StandardItem({ item }: { item: FeedItem }) {
  const { href, now, walk } = useFeedActions();
  const c = item.candidate;
  const event = cardEvent(c, item.slot, item.bucket);
  const when = useWhen(c, item.slot);
  // Rebuilt from the facts at render time so it follows the clock. A card ranked with a reason
  // keeps the line's height when the fact lapses, so its carousel never shrinks under a finger.
  const reason = item.explanation ? explanationText(item, now) : null;
  const distance = walk(c);
  return (
    <CardShell event={event}>
      <StandardCard
        href={href(c.id, c.slug)}
        title={c.title}
        meta={
          <>
            {item.explanation ? (
              reason ? (
                <Line className={styles.reason} confidence={item.explanation.term === "price" ? "verified" : undefined}>
                  {reason}
                </Line>
              ) : (
                <Line>
                  <span aria-hidden="true">{" "}</span>
                </Line>
              )
            ) : null}
            <Line>{dotted(when, where(c))}</Line>
            <Line>{dotted(<PriceText key="p" price={c.price} />, distance ? <WalkText key="w" estimate={distance} /> : null)}</Line>
          </>
        }
        media={mediaFor(c, item.slot, now, "full")}
        save={<Save event={event} />}
      />
    </CardShell>
  );
}

export function RowItem({ item }: { item: FeedItem }) {
  const { href, now, walk } = useFeedActions();
  const c = item.candidate;
  const event = cardEvent(c, item.slot, item.bucket);
  const when = useWhen(c, item.slot);
  const distance = walk(c);
  return (
    <CardShell event={event}>
      <RowCard
        href={href(c.id, c.slug)}
        title={c.title}
        meta={<>{dotted(when, where(c))}</>}
        sub={<>{dotted(<PriceText key="p" price={c.price} />, distance ? <WalkText key="w" estimate={distance} /> : null)}</>}
        thumb={mediaFor(c, item.slot, now, "thumb")}
        save={<Save event={event} />}
      />
    </CardShell>
  );
}

/** A search result as a Row. Results have no image or subcategories, so they get a poster thumb. */
export function SearchRow({ result }: { result: SearchResult }) {
  const { href, now, walk } = useFeedActions();
  const distance = walk(result);
  const event: CardEvent = {
    id: result.id,
    title: result.title,
    category: result.category,
    venue: result.venue,
    snapshot: snapshotOf(result),
    // Not ranked, so no bucket; a result carries no subcategories.
    fields: signalFields({ subcategories: [], price: result.price, neighbourhood: result.neighbourhood }, result.next),
  };
  return (
    <CardShell event={event}>
      <RowCard
        href={href(result.id, result.slug)}
        title={result.title}
        meta={<>{dotted(formatSlot(result.next, now), where(result))}</>}
        sub={<>{dotted(<PriceText key="p" price={result.price} />, distance ? <WalkText key="w" estimate={distance} /> : null)}</>}
        thumb={
          <EventMedia
            id={result.id}
            title={result.title}
            category={result.category}
            image={null}
            sources={result.sources}
            word={posterWord({ ...result, subcategories: [] })}
            venue={where(result) ?? "Toronto"}
            date={formatSlot(result.next, now)}
            size="thumb"
          />
        }
        save={<Save event={event} />}
      />
    </CardShell>
  );
}
