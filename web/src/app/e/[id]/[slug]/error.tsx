"use client";

import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { BackToDiscover } from "@/components/detail/BackToDiscover";
import styles from "@/components/detail/Detail.module.css";

/** The event couldn't be loaded (e.g. the database is unreachable). No internals are shown. */
export default function EventError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className={`column ${styles.message}`}>
      <h1 className={`hero-title ${styles.messageTitle}`}>Event</h1>
      <div className={styles.messageBody}>
        <EmptyState
          title="Couldn’t load this event"
          action={
            <div className={styles.links}>
              <Button onClick={reset}>Try again</Button>
              <BackToDiscover />
            </div>
          }
        >
          Check your connection and try again.
        </EmptyState>
      </div>
    </main>
  );
}
