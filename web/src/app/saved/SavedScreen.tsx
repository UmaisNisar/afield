"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ButtonLink } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { parseDiscoveryContext, withContext } from "@/lib/discovery-context";
import styles from "./saved.module.css";

function BackToDiscover() {
  return <ButtonLink href={withContext("/", parseDiscoveryContext(useSearchParams()))}>Back to Discover</ButtonLink>;
}

export function SavedScreen() {
  return (
    <main className={`column ${styles.screen}`}>
      <h1 className={`hero-title ${styles.title}`}>Saved</h1>
      <div className={styles.body}>
        <EmptyState
          title="Nothing saved yet"
          action={
            <Suspense fallback={<ButtonLink href="/">Back to Discover</ButtonLink>}>
              <BackToDiscover />
            </Suspense>
          }
        />
      </div>
    </main>
  );
}
