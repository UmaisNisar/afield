import type { Metadata } from "next";
import { CircleButton } from "@/components/CircleButton";
import { Icon } from "@/components/Icon";
import styles from "./map.module.css";

export const metadata: Metadata = { title: "Map" };

/** M1 placeholder: MapLibre arrives in M4. The floating controls keep their final geometry. */
export default function MapPage() {
  return (
    <main className={styles.screen}>
      <h1 className="visually-hidden">Map</h1>
      <div className={`column ${styles.controls}`}>
        <button
          type="button"
          className={`glass ${styles.searchPill}`}
          aria-disabled="true"
          aria-describedby="map-disabled-reason"
        >
          <Icon name="search" size={20} />
          <span>Search Toronto…</span>
        </button>
        <CircleButton icon="locate" label="Show my location" glass aria-disabled="true" aria-describedby="map-disabled-reason" />
      </div>
      <p id="map-disabled-reason" className="visually-hidden">
        Map search and location arrive with the map in a later milestone.
      </p>
      <p className={styles.empty}>The map arrives once events do.</p>
    </main>
  );
}
