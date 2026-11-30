"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Chip } from "@/components/Chip";
import { CircleButton } from "@/components/CircleButton";
import { EmptyState } from "@/components/EmptyState";
import { Sheet } from "@/components/Sheet";
import {
  parseDiscoveryContext,
  toggleFilter,
  withContext,
  type DiscoveryContext,
  type Filter,
  type Horizon,
} from "@/lib/discovery-context";
import { contextualTitle } from "@/lib/time/toronto";
import { HorizonTabs } from "./HorizonTabs";
import styles from "./DiscoverScreen.module.css";

const FILTER_LABELS: Record<Filter, string> = { free: "Free", near: "Near me", under25: "Under $25" };

const COMING_SOON = {
  search: { title: "Search", body: "Search arrives in a later milestone." },
  settings: { title: "Settings", body: "Privacy, sources and credits arrive in a later milestone." },
  filters: { title: "More filters", body: "More filters arrive in a later milestone." },
} as const;
type ComingSoon = keyof typeof COMING_SOON;

const PANEL_ID = "discover-feed";

const subscribeNever = () => () => {};

export interface DiscoverScreenProps {
  initialNow: string;
  /** The canonical query the server rendered with. */
  initialQuery: string;
}

export function DiscoverScreen({ initialNow, initialQuery }: DiscoverScreenProps) {
  // The URL is the source of truth; replaceState keeps Next's useSearchParams in sync. During
  // hydration we render the server's query instead: offline, the service worker may serve the
  // cached "/" HTML for "/?f=free", and React does not patch mismatched attributes.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const liveQuery = useSearchParams().toString();
  const context = parseDiscoveryContext(new URLSearchParams(hydrated ? liveQuery : initialQuery));
  const [now, setNow] = useState(() => new Date(initialNow));
  // Kind and open state are separate so the content stays put during the close transition.
  const [sheet, setSheet] = useState<ComingSoon>("search");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const sentinelRef = useRef<HTMLSpanElement>(null);
  const feedRef = useRef<HTMLElement>(null);
  const compactRef = useRef<HTMLDivElement>(null);

  // Keep the contextual title current. It renders with the server's time first, so hydration
  // matches; the first tick corrects a page served from the offline cache, and returning to the
  // app after hours in the background ticks again.
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  // The compact frosted header appears once the bottom of the inline horizon switch passes under
  // it. A 1 px sentinel at that edge flips intersection state on any scroll step, however small.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const header = compactRef.current;
    if (!sentinel || !header) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const above = !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0);
        // Hiding the header while it holds focus would drop focus: hand it to the main tab first.
        if (!above && header.contains(document.activeElement)) {
          const id = document.activeElement?.id.replace(/^compact-/, "");
          if (id) document.getElementById(id)?.focus({ preventScroll: true });
        }
        setCompact(above);
      },
      { rootMargin: `-${header.offsetHeight}px 0px 0px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  const update = useCallback((next: DiscoveryContext) => {
    window.history.replaceState(null, "", withContext("/", next));
  }, []);

  const setHorizon = (horizon: Horizon) => {
    if (horizon === context.horizon) return;
    update({ ...context, horizon });
    // Reset to the top of the feed, not the top of the page (UX_DESIGN §3.1).
    const feed = feedRef.current;
    if (feed) {
      const feedTop = feed.getBoundingClientRect().top + window.scrollY - (compactRef.current?.offsetHeight ?? 0);
      if (window.scrollY > feedTop) window.scrollTo({ top: feedTop });
    }
  };

  const title = contextualTitle(context.horizon, now);
  const comingSoon = COMING_SOON[sheet];
  const openSheet = (kind: ComingSoon) => {
    setSheet(kind);
    setSheetOpen(true);
  };

  return (
    <>
      <main className={`column ${styles.screen}`}>
        <header className={styles.header} data-testid="discover-header">
          <div className={styles.topRow}>
            <span className={styles.wordmark}>afield</span>
            <div className={styles.actions}>
              <CircleButton icon="search" label="Search" aria-haspopup="dialog" onClick={() => openSheet("search")} />
              <CircleButton
                icon="more"
                label="Settings and more"
                aria-haspopup="dialog"
                onClick={() => openSheet("settings")}
              />
            </div>
          </div>
          <h1 className={`hero-title ${styles.title}`} data-long={title.length > 18 || undefined}>
            {title}
          </h1>
          <div className={styles.tabs}>
            <HorizonTabs value={context.horizon} onChange={setHorizon} idPrefix="tab" panelId={PANEL_ID} />
            <span ref={sentinelRef} className={styles.sentinel} aria-hidden="true" />
          </div>
          <div role="group" aria-label="Quick filters" className={styles.chips}>
            {(Object.keys(FILTER_LABELS) as Filter[]).map((f) => (
              <Chip key={f} pressed={context.filters.includes(f)} onClick={() => update(toggleFilter(context, f))}>
                {FILTER_LABELS[f]}
              </Chip>
            ))}
            <Chip aria-haspopup="dialog" onClick={() => openSheet("filters")}>
              More
            </Chip>
          </div>
        </header>

        <section
          ref={feedRef}
          id={PANEL_ID}
          role="tabpanel"
          aria-labelledby={`tab-${context.horizon}`}
          tabIndex={0}
          className={styles.feed}
        >
          <div key={context.horizon} className={styles.fade}>
            <EmptyState title="Events arrive soon.">The Toronto data pipeline is being built.</EmptyState>
          </div>
        </section>
      </main>

      <div
        ref={compactRef}
        className={`glass ${styles.compactHeader}`}
        data-testid="compact-header"
        data-visible={compact || undefined}
        aria-hidden={!compact}
        inert={!compact}
      >
        <div className="column">
          <HorizonTabs value={context.horizon} onChange={setHorizon} idPrefix="compact-tab" panelId={PANEL_ID} />
        </div>
      </div>

      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={comingSoon.title}>
        <p>{comingSoon.body}</p>
      </Sheet>
    </>
  );
}
