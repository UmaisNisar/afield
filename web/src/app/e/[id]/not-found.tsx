import type { Metadata } from "next";
import { EmptyState } from "@/components/EmptyState";
import { BackToDiscover } from "@/components/detail/BackToDiscover";
import styles from "@/components/detail/Detail.module.css";

export const metadata: Metadata = { title: "Event not found", robots: { index: false } };

/** An unknown or removed event id (for /e/[id] and /e/[id]/[slug]). */
export default function EventNotFound() {
  return (
    <main className={`column ${styles.message}`}>
      <h1 className={`hero-title ${styles.messageTitle}`}>Not listed</h1>
      <div className={styles.messageBody}>
        <EmptyState title="This event is no longer listed" action={<BackToDiscover />}>
          It may have ended, or its organiser took it down. There’s more on Discover.
        </EmptyState>
      </div>
    </main>
  );
}
