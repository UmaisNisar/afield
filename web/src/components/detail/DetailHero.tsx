"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import { SaveButton } from "@/components/SaveButton";
import { Toast, type ToastMessage } from "@/components/saved/Toast";
import type { SaveSignalFields, SaveSnapshot } from "@/lib/store/saves";
import { useSaves } from "@/lib/store/saves";
import { parseDiscoveryContext, withContext } from "@/lib/discovery-context";
import { DetailIcon } from "./DetailIcon";
import styles from "./Detail.module.css";

/** True when this page is the document the tab first loaded (a direct visit or a reload). */
function landedHere(): boolean {
  try {
    const nav = performance.getEntriesByType("navigation")[0];
    if (!nav) return true;
    return new URL(nav.name).pathname === window.location.pathname;
  } catch {
    return true;
  }
}

function BackLink({ href }: { href: string }) {
  const router = useRouter();
  return (
    <Link
      href={href}
      aria-label="Back"
      className={`glass ${styles.circle}`}
      onClick={(e) => {
        // Came here inside the app: go back, so Discover keeps its scroll position.
        if (!landedHere() && window.history.length > 1 && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          router.back();
        }
      }}
    >
      <DetailIcon name="back" />
    </Link>
  );
}

function BackWithContext() {
  return <BackLink href={withContext("/", parseDiscoveryContext(useSearchParams()))} />;
}

export interface DetailHeroProps {
  snapshot: SaveSnapshot;
  /** M6: the fields a save or unsave from here records (no bucket: the page wasn't ranked). */
  fields: SaveSignalFields;
  /** The image or poster, already in its reserved 3:2 box. */
  media: ReactNode;
}

/** The 3:2 media with glass back, save and share circles floating over it (UX_DESIGN §3.2). */
export function DetailHero({ snapshot, fields, media }: DetailHeroProps) {
  const { ready, isSaved, toggle } = useSaves();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const say = (text: string) => setToast({ id: Date.now(), text });

  const share = async () => {
    const url = `${window.location.origin}/e/${encodeURIComponent(snapshot.id)}/${encodeURIComponent(snapshot.slug)}`;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: snapshot.title, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return; // the user closed the sheet
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      say("Link copied");
    } catch {
      say("Couldn’t copy the link");
    }
  };

  return (
    <div className={styles.hero}>
      <div className={styles.media}>{media}</div>
      <div className={styles.controls}>
        {/* The fallback has the same geometry: only the href changes once the query is read. */}
        <Suspense fallback={<BackLink href="/" />}>
          <BackWithContext />
        </Suspense>
        <div className={styles.controlGroup}>
          <button type="button" aria-label="Share" className={`glass ${styles.circle}`} onClick={() => void share()}>
            <DetailIcon name="share" />
          </button>
          <SaveButton
            title={snapshot.title}
            saved={ready && isSaved(snapshot.id)}
            glass
            onSavedChange={() => void toggle(snapshot, fields)}
          />
        </div>
      </div>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
