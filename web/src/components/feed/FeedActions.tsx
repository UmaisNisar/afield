"use client";

import { createContext, useContext, useMemo } from "react";
import type { Category, Horizon, Slot } from "@/lib/contracts";
import type { WalkEstimate } from "@/lib/geo/distance";
import { walkFrom, type Origin } from "@/lib/geo/origin";
import type { ImpressionMeta } from "@/lib/client/impressions";
import type { SignalFields } from "@/lib/ranking/profile";
import type { SaveSnapshot } from "@/lib/store/saves";

/** What a card needs to know about an event to save it, dismiss it, or record an impression. */
export interface CardEvent {
  id: string;
  title: string;
  category: Category;
  venue: string | null;
  snapshot: SaveSnapshot;
  /** M6: what its signals record (`signalFields(candidate, slot, bucket)`). */
  fields: SignalFields;
}

export interface FeedActions {
  /** Ticks every minute: relative labels ("in 40 min") use it; ranking does not. */
  now: Date;
  /** The horizon the feed shows ("8 dates this week"). */
  horizon: Horizon;
  /** Event detail link that carries the DiscoveryContext along (/e/{id}/{slug}?h=week…). */
  href(id: string, slug: string): string;
  isSaved(id: string): boolean;
  toggleSave(snapshot: SaveSnapshot, fields?: SignalFields): void;
  /** Long-press, right-click or the context-menu key: the card's action sheet. */
  openMenu(event: CardEvent): void;
  /** The accessible "Not for me" button: dismiss straight away (with undo). */
  dismiss(event: CardEvent): void;
  /** Ref callback factory for impression tracking (≥ 50 % visible for ≥ 1 s). */
  observe(event: CardEvent): (el: Element | null) => void;
  /** The walk estimate from the origin the feed was ranked with; null without one (or without coordinates). */
  walk(place: Place | null): WalkEstimate | null;
}

/** Anything with (possibly missing) coordinates: a candidate, a search result. */
export interface Place {
  readonly lat?: number | null;
  readonly lng?: number | null;
}

const noop = () => {};

export function eventPath(id: string, slug: string): string {
  return `/e/${encodeURIComponent(id)}/${encodeURIComponent(slug)}`;
}

export const FeedActionsContext = createContext<FeedActions>({
  now: new Date(0),
  horizon: "today",
  href: (id, slug) => eventPath(id, slug),
  isSaved: () => false,
  toggleSave: noop,
  openMenu: noop,
  dismiss: noop,
  observe: () => noop,
  walk: () => null,
});

export function useFeedActions(): FeedActions {
  return useContext(FeedActionsContext);
}

/** The snapshot a save keeps on the device (Saved works offline and after the event is gone). */
export function snapshotOf(e: {
  id: string;
  slug: string;
  title: string;
  category: Category;
  venue: string | null;
  neighbourhood: string | null;
  price: SaveSnapshot["price"];
  next: Slot | null;
}): SaveSnapshot {
  return {
    id: e.id,
    slug: e.slug,
    title: e.title,
    category: e.category,
    venue: e.venue,
    neighbourhood: e.neighbourhood,
    next: e.next,
    price: e.price,
  };
}

export interface FeedActionsInput {
  now: Date;
  horizon: Horizon;
  /** The serialised DiscoveryContext ("" for the default), appended to detail links. */
  contextQuery: string;
  isSaved(id: string): boolean;
  toggleSave(snapshot: SaveSnapshot, fields?: SignalFields): Promise<unknown>;
  openMenu(event: CardEvent): void;
  dismiss(event: CardEvent): void;
  track(el: Element | null, meta: ImpressionMeta): void;
  /** Where walks are measured from (the one the feed was ranked with), or null. */
  origin: Origin | null;
}

/** A stable context value: cards re-render only when one of these inputs changes. */
export function useFeedActionsValue({
  now,
  horizon,
  contextQuery,
  isSaved,
  toggleSave,
  openMenu,
  dismiss,
  track,
  origin,
}: FeedActionsInput): FeedActions {
  return useMemo(
    () => ({
      now,
      horizon,
      href: (id: string, slug: string) => (contextQuery ? `${eventPath(id, slug)}?${contextQuery}` : eventPath(id, slug)),
      isSaved,
      toggleSave: (snapshot: SaveSnapshot, fields?: SignalFields) => void toggleSave(snapshot, fields),
      openMenu: (event: CardEvent) => openMenu(event),
      dismiss,
      observe: (event: CardEvent) => (el: Element | null) =>
        track(el, { eventId: event.id, category: event.category, venue: event.venue, fields: event.fields }),
      walk: (place: Place | null) =>
        place && typeof place.lat === "number" && typeof place.lng === "number" ? walkFrom(origin, { lat: place.lat, lng: place.lng }) : null,
    }),
    [now, horizon, contextQuery, isSaved, toggleSave, openMenu, dismiss, track, origin],
  );
}
