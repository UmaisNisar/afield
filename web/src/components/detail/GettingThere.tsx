"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ConfidenceText } from "@/components/ConfidenceText";
import { Icon } from "@/components/Icon";
import { LocationSheet } from "@/components/location/LocationSheet";
import { DEFAULT_CONTEXT, parseDiscoveryContext } from "@/lib/discovery-context";
import { useOrigin, walkFrom } from "@/lib/geo/origin";
import { mapHref } from "@/lib/map/params";
import { DetailIcon } from "./DetailIcon";
import { walkingDirectionsUrl } from "./maps";
import { useMapsProvider } from "./MapsLink";
import styles from "./Detail.module.css";

/*
 * "Getting there" (UX_DESIGN §3.2 item 5, MAP_AND_LOCATION §3): the walk estimate from the
 * person's starting point, labelled and styled as an estimate, plus a walking-directions deep link
 * that names the destination only. No routing API: the maps app works out the real route.
 * Transit and parking arrive in M5. The walk line has a fixed one-line height, so the page doesn't
 * move when the origin loads on the device after the server-rendered page.
 */

function ShowOnMap({ eventId }: { eventId: string }) {
  const href = mapHref(parseDiscoveryContext(useSearchParams()), { eventId });
  return <MapLink href={href} />;
}

function MapLink({ href }: { href: string }) {
  return (
    <Link href={href} className={styles.textLink}>
      <Icon name="map" size={20} />
      <span className={styles.linkText}>Show on map</span>
    </Link>
  );
}

export interface GettingThereProps {
  eventId: string;
  lat: number;
  lng: number;
}

export function GettingThere({ eventId, lat, lng }: GettingThereProps) {
  const { ready, origin } = useOrigin();
  const provider = useMapsProvider();
  const [sheetOpen, setSheetOpen] = useState(false);
  const estimate = walkFrom(origin, { lat, lng });

  let walk;
  if (!ready) {
    walk = null; // the row keeps its height until the device state has loaded
  } else if (estimate && origin) {
    walk = (
      <p className={styles.walkLine} data-testid="detail-walk">
        <span className={styles.walkTime}>
          <ConfidenceText state="estimated" firstUse>
            {estimate.label.replace(/^≈\s*/, "")}
          </ConfidenceText>
        </span>
        <span className={styles.walkFrom}>{origin.source === "start" ? `from ${origin.label}` : "from where you are"}</span>
        <button type="button" className={styles.walkChange} aria-haspopup="dialog" onClick={() => setSheetOpen(true)}>
          Change<span className="visually-hidden"> starting point</span>
        </button>
      </p>
    );
  } else {
    walk = (
      <button
        type="button"
        className={styles.textLink}
        aria-haspopup="dialog"
        data-testid="detail-walk-set"
        onClick={() => setSheetOpen(true)}
      >
        Set where you’re starting from
      </button>
    );
  }

  return (
    <section className={styles.section} aria-labelledby="getting-h" data-testid="getting-there">
      <h2 id="getting-h" className={styles.sectionLabel}>
        Getting there
      </h2>
      <div className={styles.walkRow}>{walk}</div>
      <div className={styles.links}>
        <a
          href={walkingDirectionsUrl({ lat, lng }, provider)}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.secondary}
        >
          <DetailIcon name="pin" />
          Walking directions
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
        <Suspense fallback={<MapLink href={mapHref(DEFAULT_CONTEXT, { eventId })} />}>
          <ShowOnMap eventId={eventId} />
        </Suspense>
      </div>
      <LocationSheet open={sheetOpen} onClose={() => setSheetOpen(false)} reason="locate" />
    </section>
  );
}
