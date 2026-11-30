import type { Metadata } from "next";
import { EmptyState } from "@/components/EmptyState";
import { RetryButton } from "./RetryButton";
import styles from "./offline.module.css";

export const metadata: Metadata = { title: "Offline", robots: { index: false } };

/** Precached by the service worker and served when a page can't be fetched or found in the cache. */
export default function OfflinePage() {
  return (
    <main className={`column ${styles.screen}`}>
      <h1 className={`hero-title ${styles.title}`}>You’re offline</h1>
      <div className={styles.body}>
        <EmptyState title="This page needs a connection." action={<RetryButton />}>
          Discover, Map and Saved still open while you’re offline. Try this page again once you’re connected.
        </EmptyState>
      </div>
    </main>
  );
}
