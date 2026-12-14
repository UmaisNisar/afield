"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { EmptyState } from "@/components/EmptyState";
import { BackToDiscover } from "@/components/detail/BackToDiscover";
import type { SavedEvent } from "@/lib/contracts";
import { useOnline } from "@/lib/client/online";
import { parseDiscoveryContext, serialiseDiscoveryContext } from "@/lib/discovery-context";
import { formatClock, formatDayHeading } from "@/lib/format/time";
import { useSaves } from "@/lib/store/saves";
import { Toast, type ToastMessage } from "./Toast";
import { SavedRow } from "./SavedRow";
import { detectSlotChanges, groupSaved, torontoDayKey, type SlotChange } from "./savedModel";
import styles from "./Saved.module.css";

/*
 * Moved slots found by a refresh, kept for this session. The store keeps only the latest slot,
 * so after a reload a change is no longer known (reported as an API gap).
 */
const sessionChanges = new Map<string, SlotChange>();

type RefreshState = "idle" | "refreshing" | "failed";

function useClock(everyMs = 60_000): Date | null {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, everyMs);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [everyMs]);
  return now;
}

function asOf(ms: number, now: Date): string {
  const date = new Date(ms);
  return torontoDayKey(date) === torontoDayKey(now) ? formatClock(date) : formatDayHeading(date);
}

function RefreshLine({ online, state, lastRefresh, now }: { online: boolean; state: RefreshState; lastRefresh: number | null; now: Date }) {
  let text: string;
  if (!online) text = lastRefresh ? `Offline · showing what we had at ${asOf(lastRefresh, now)}` : "Offline · showing your saved copies";
  else if (state === "failed")
    text = lastRefresh ? `Couldn’t refresh · showing what we had at ${asOf(lastRefresh, now)}` : "Couldn’t check for changes";
  else if (state === "refreshing" && !lastRefresh) text = "Checking for changes…";
  else text = lastRefresh ? `Checked for changes at ${asOf(lastRefresh, now)}` : "";
  // Always the same height, so the list never moves when the text changes.
  return (
    <p className={styles.refresh} role="status">
      {text}
    </p>
  );
}

function Skeleton() {
  return (
    <div className={styles.skeleton} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className={styles.skeletonRow}>
          <span className={styles.skeletonThumb} />
          <span className={styles.skeletonLines}>
            <span className={styles.skeletonBar} style={{ width: "70%" }} />
            <span className={styles.skeletonBar} style={{ width: "45%" }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Saved (UX_DESIGN §3.4): one list from the device, refreshed in the background, never blocked. */
export function SavedList({ headingRef }: { headingRef: RefObject<HTMLHeadingElement | null> }) {
  const { ready, saved, remove, restore, refresh, lastRefresh } = useSaves();
  const online = useOnline();
  const now = useClock();
  const query = serialiseDiscoveryContext(parseDiscoveryContext(useSearchParams()));
  const [state, setState] = useState<RefreshState>("idle");
  const [changes, setChanges] = useState<ReadonlyMap<string, SlotChange>>(() => new Map(sessionChanges));
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // The save Undo just put back: its row opens to its height (no jump) and takes focus.
  const [restored, setRestored] = useState<string | null>(null);
  const latest = useRef<readonly SavedEvent[]>(saved);

  useEffect(() => {
    latest.current = saved;
  }, [saved]);

  const runRefresh = useCallback(async () => {
    const before = latest.current;
    setState("refreshing");
    const result = await refresh();
    setState(result.ok ? "idle" : "failed");
    // The store publishes before refresh() resolves; read the list on the next frame, once rendered.
    window.requestAnimationFrame(() => {
      const found = detectSlotChanges(before, latest.current, new Date());
      if (found.size === 0) return;
      for (const [id, change] of found) sessionChanges.set(id, change);
      setChanges(new Map(sessionChanges));
    });
  }, [refresh]);

  // On open, and again whenever the connection comes back. Never blocks the list.
  useEffect(() => {
    if (!ready || !online) return;
    const frame = window.requestAnimationFrame(() => void runRefresh());
    return () => window.cancelAnimationFrame(frame);
  }, [ready, online, runRefresh]);

  const onRemove = useCallback(
    async (item: SavedEvent) => {
      const removed = await remove(item.id);
      headingRef.current?.focus(); // the row (and its button) is gone: keep focus on the screen
      if (!removed) return;
      setToast({
        id: Date.now(),
        text: `Removed “${removed.title}”`,
        action: {
          label: "Undo",
          // The same object back (snapshot and savedAt), so it returns to the same place in the list.
          onClick: () =>
            void restore(removed).then(() => {
              setRestored(removed.id);
              // The toast (and its button) is going away: focus the restored row's link instead.
              window.requestAnimationFrame(() => {
                document.querySelector<HTMLElement>(`[data-saved-id="${CSS.escape(removed.id)}"] a`)?.focus();
              });
            }),
        },
      });
    },
    [remove, restore, headingRef],
  );
  const entered = useCallback(() => setRestored(null), []);

  // One toast for every state, so its live region stays mounted when the last save is removed.
  const toastEl = <Toast message={toast} onDismiss={() => setToast(null)} />;
  let content: ReactNode;
  if (!ready || !now) {
    content = <Skeleton />;
  } else if (saved.length === 0) {
    content = <EmptyState title="Nothing saved yet" action={<BackToDiscover />} />;
  } else {
    const { upcoming, past } = groupSaved(saved, now);
    content = (
      <>
        <RefreshLine online={online} state={state} lastRefresh={lastRefresh} now={now} />
        {upcoming.length === 0 ? <p className={styles.none}>Nothing coming up. Past saves are below.</p> : null}
        {upcoming.map((group) => (
          <section key={group.key} className={styles.day} aria-labelledby={`day-${group.key}`}>
            <h2 id={`day-${group.key}`} className={styles.dayHeading}>
              {formatDayHeading(new Date(group.dayIso))}
            </h2>
            <ul className={styles.list}>
              {group.items.map((s) => (
                <SavedRow
                  key={s.id}
                  saved={s}
                  query={query}
                  now={now}
                  upcoming
                  change={changes.get(s.id)}
                  onRemove={(item) => void onRemove(item)}
                  entering={restored === s.id}
                  onEntered={entered}
                />
              ))}
            </ul>
          </section>
        ))}
        {past.length > 0 ? (
          <details className={styles.past}>
            <summary className={styles.pastSummary}>Past ({past.length})</summary>
            <ul className={styles.list}>
              {past.map((s) => (
                <SavedRow
                  key={s.id}
                  saved={s}
                  query={query}
                  now={now}
                  upcoming={false}
                  change={undefined}
                  onRemove={(item) => void onRemove(item)}
                  entering={restored === s.id}
                  onEntered={entered}
                />
              ))}
            </ul>
          </details>
        ) : null}
      </>
    );
  }

  return (
    <>
      {content}
      {toastEl}
    </>
  );
}
