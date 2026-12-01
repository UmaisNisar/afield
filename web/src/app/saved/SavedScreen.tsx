"use client";

import { Suspense, useRef } from "react";
import { SavedList } from "@/components/saved/SavedList";
import styles from "./saved.module.css";

/**
 * Saved. Prerendered as a static shell (the service worker precaches it); the list itself comes
 * from the device after hydration, so it works offline.
 */
export function SavedScreen() {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <main className={`column ${styles.screen}`}>
      <h1 ref={heading} tabIndex={-1} className={`hero-title ${styles.title}`}>
        Saved
      </h1>
      <div className={styles.body}>
        <Suspense fallback={null}>
          <SavedList headingRef={heading} />
        </Suspense>
      </div>
    </main>
  );
}
