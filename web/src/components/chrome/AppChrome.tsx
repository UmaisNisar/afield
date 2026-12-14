"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { lazySheet } from "@/components/lazySheet";
import type { SurpriseSheetProps } from "@/components/surprise/SurpriseSheet";
import { parseDiscoveryContext, withContext } from "@/lib/discovery-context";
import styles from "./AppChrome.module.css";

const DESTINATIONS: ReadonlyArray<{ href: string; label: string; icon: IconName }> = [
  { href: "/", label: "Discover", icon: "compass" },
  { href: "/map", label: "Map", icon: "map" },
  { href: "/saved", label: "Saved", icon: "heart" },
];

// Its own chunk, off every route's first load (M8 S6, components/lazySheet.tsx).
const SurpriseSheet = lazySheet<SurpriseSheetProps>(
  () => import("@/components/surprise/SurpriseSheet").then((m) => m.SurpriseSheet),
  (props) => props.openedAt !== null,
);

/** Scroll distance (px) that must accumulate in one direction before the capsule changes mode. */
const SCROLL_HYSTERESIS = 8;

/** Compact while scrolling down, expanded on scroll up or near the top. Only label width changes. */
function useCompactOnScroll(): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const y = window.scrollY;
        if (y < 40) setCompact(false);
        else if (y - last > SCROLL_HYSTERESIS) setCompact(true);
        else if (last - y > SCROLL_HYSTERESIS) setCompact(false);
        else return;
        last = y;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return compact;
}

function Capsule({ search }: { search: string }) {
  const pathname = usePathname();
  const compact = useCompactOnScroll();
  const context = parseDiscoveryContext(new URLSearchParams(search));

  return (
    <nav aria-label="Primary" className={`glass ${styles.capsule}`} data-compact={compact || undefined}>
      <ul className={styles.items}>
        {DESTINATIONS.map((d) => {
          const active = d.href === "/" ? pathname === "/" : pathname.startsWith(d.href);
          return (
            <li key={d.href}>
              <Link
                href={withContext(d.href, context)}
                className={styles.item}
                aria-current={active ? "page" : undefined}
              >
                <Icon name={d.icon} size={20} filled={active && d.icon === "heart"} />
                <span className={styles.label}>{d.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Reads the live query string; needs Suspense so static pages can prerender the plain capsule. */
function CapsuleWithContext() {
  // Marks the document once the live capsule has replaced the static fallback (tests wait on it
  // before measuring the chrome, so they never measure a node that is about to be swapped).
  useEffect(() => {
    document.documentElement.dataset.chrome = "ready";
  }, []);
  return <Capsule search={useSearchParams().toString()} />;
}

export function AppChrome() {
  // When the ✦ sheet was opened (each open has its own time), or null while it is closed.
  const [surpriseAt, setSurpriseAt] = useState<number | null>(null);
  return (
    <>
      <div className={styles.bar}>
        {/* The fallback has identical geometry, so the swap after hydration moves nothing. */}
        <Suspense fallback={<Capsule search="" />}>
          <CapsuleWithContext />
        </Suspense>
        <button
          type="button"
          className={`glass ${styles.surprise}`}
          aria-label="Surprise me"
          aria-haspopup="dialog"
          onClick={() => setSurpriseAt(Date.now())}
          data-testid="surprise"
        >
          <span className={styles.surpriseDisc}>
            <Icon name="sparkle" size={24} filled />
          </span>
        </button>
      </div>
      <SurpriseSheet openedAt={surpriseAt} onClose={() => setSurpriseAt(null)} />
    </>
  );
}
