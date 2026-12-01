"use client";

import { useSyncExternalStore } from "react";
import { DetailIcon } from "./DetailIcon";
import { mapsProviderFor, placeUrl, type MapsPlace, type MapsProvider } from "./maps";
import styles from "./Detail.module.css";

const subscribeNever = () => () => {};

/**
 * Apple or Google Maps for this device. The server (and hydration) render Apple Maps; other
 * devices switch to Google Maps right after. Only the href changes, so nothing moves.
 */
export function useMapsProvider(): MapsProvider {
  return useSyncExternalStore(
    subscribeNever,
    () => mapsProviderFor(navigator.userAgent),
    () => "apple",
  );
}

/** "Open in Maps" for the venue (destination only). */
export function PlaceMapsLink({ place }: { place: MapsPlace }) {
  const href = placeUrl(place, useMapsProvider());
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={styles.secondary}>
      <DetailIcon name="pin" />
      Open in Maps
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
