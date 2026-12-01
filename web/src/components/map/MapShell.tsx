import { Icon } from "@/components/Icon";
import styles from "./MapChrome.module.css";

/**
 * What the Map screen looks like before its code and data arrive: the same floating controls and
 * the sheet at Peek, with identical geometry, so nothing moves when the live screen covers it.
 * Server-rendered by the /map page (no client JS); the live screen is in MapHost, on top.
 */
export function MapShell() {
  return (
    <main className={styles.shell} aria-busy="true">
      <div className={styles.screen} data-detent="peek">
        <h1 className="visually-hidden">Map</h1>
        <div className={styles.canvas} />
        <div className={styles.locate} aria-hidden="true">
          <span className={`glass ${styles.locatePlaceholder}`} />
        </div>
        <div className={`column ${styles.controls}`}>
          <div className={styles.searchRow}>
            <span className={`glass ${styles.searchPill}`} aria-hidden="true">
              <Icon name="search" size={20} />
              <span>Search Toronto…</span>
            </span>
          </div>
          <div className={styles.chips} />
        </div>
        <section className={`glass ${styles.sheet}`} data-detent="peek" aria-label="Events on the map">
          <span className={styles.handle}>
            <span className={styles.grabber} />
          </span>
          <div className={styles.header}>
            <span className={styles.headerText}>
              <span className={styles.count}>Loading events…</span>
              <span className={styles.sub}>&nbsp;</span>
            </span>
          </div>
        </section>
      </div>
    </main>
  );
}
