"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useRef } from "react";
import { Icon } from "@/components/Icon";
import { SavedList } from "@/components/saved/SavedList";
import { isUpcoming } from "@/components/saved/savedModel";
import { DEFAULT_CONTEXT, parseDiscoveryContext } from "@/lib/discovery-context";
import { mapHref } from "@/lib/map/params";
import { useSaves } from "@/lib/store/saves";
import styles from "./saved.module.css";

/** "Show on map": all upcoming saves on the Map, with the current DiscoveryContext (UX_DESIGN §3.4). */
function ShowOnMap({ href }: { href: string }) {
  const saves = useSaves();
  const now = new Date();
  const any = saves.saved.some((s) => s.status !== "cancelled" && s.status !== "missing" && isUpcoming(s, now));
  // Hidden, not removed, while there is nothing upcoming: the title row keeps its geometry.
  return (
    <Link href={href} className={styles.showOnMap} data-hidden={!any || undefined} aria-hidden={!any || undefined} tabIndex={any ? undefined : -1}>
      <Icon name="map" size={20} />
      Show on map
    </Link>
  );
}

function ShowOnMapWithContext() {
  return <ShowOnMap href={mapHref(parseDiscoveryContext(useSearchParams()), { saved: true })} />;
}

/**
 * Saved. Prerendered as a static shell (the service worker precaches it); the list itself comes
 * from the device after hydration, so it works offline.
 */
export function SavedScreen() {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <main className={`column ${styles.screen}`}>
      <div className={styles.titleRow}>
        <h1 ref={heading} tabIndex={-1} className={`hero-title ${styles.title}`}>
          Saved
        </h1>
        <Suspense fallback={<ShowOnMap href={mapHref(DEFAULT_CONTEXT, { saved: true })} />}>
          <ShowOnMapWithContext />
        </Suspense>
      </div>
      <div className={styles.body}>
        <Suspense fallback={null}>
          <SavedList headingRef={heading} />
        </Suspense>
      </div>
    </main>
  );
}
