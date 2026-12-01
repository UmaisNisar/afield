"use client";

/** React side of candidates-core: one horizon's payload, with offline, cache and expiry state. */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { CandidatesResponse, Horizon } from "@/lib/contracts";
import { EMPTY_ENTRY, candidatesStore, candidatesView, loadCandidates, seedCandidates } from "./candidates-core";
import { isOnline, useOnline } from "./online";

/** How often an open, visible page re-checks expiry and the 5-minute freshness. */
export const RECHECK_MS = 60 * 1000;

export interface CandidatesResult {
  /** The best payload to describe; may be one whose window has ended (see `expired`). */
  data: CandidatesResponse | null;
  /**
   * "loading": nothing current yet and a load is under way (data may be an ended payload).
   * "error": the last load failed and nothing current exists (data may be an ended payload).
   * "ready": data is current (possibly from a cache, see fromCache).
   */
  state: "loading" | "ready" | "error";
  offline: boolean;
  fromCache: boolean;
  /** data.window.end has passed: don't rank it, say the listings have ended. */
  expired: boolean;
  retry(): void;
}

/** Fires on a 1-minute tick and when the page becomes visible again (iOS resumes a PWA from hours ago). */
function subscribeRecheck(callback: () => void): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "visible") callback();
  };
  const timer = setInterval(() => {
    if (document.visibilityState !== "hidden") callback();
  }, RECHECK_MS);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

export function useCandidates(horizon: Horizon, initial?: CandidatesResponse | null): CandidatesResult {
  const usable = initial && initial.window?.horizon === horizon ? initial : null;
  const entry = useSyncExternalStore(
    candidatesStore.subscribe,
    () => candidatesStore.get()[horizon],
    () => EMPTY_ENTRY,
  );
  const online = useOnline();
  // Until the store holds this horizon, describe the server payload (same object on server and client).
  const data = entry.data ?? usable;

  // Re-evaluated on every render and on the recheck tick. The server snapshot is false: the server
  // never builds an ended window, and hydration must match what it rendered.
  const endMs = data ? Date.parse(data.window.end) : null;
  const getExpired = useCallback(() => endMs !== null && endMs <= Date.now(), [endMs]);
  const expired = useSyncExternalStore(subscribeRecheck, getExpired, () => false);

  useEffect(() => {
    if (usable) void seedCandidates(horizon, usable);
    void loadCandidates(horizon);
  }, [horizon, usable]);

  // Each tick and each return to the foreground: core refetches if the window has ended or the
  // data was fetched 5+ minutes ago, and does nothing otherwise. Offline, "back online" handles it.
  useEffect(
    () =>
      subscribeRecheck(() => {
        if (isOnline()) void loadCandidates(horizon);
      }),
    [horizon],
  );

  // The window ended while this page was open: reload now rather than at the next tick.
  useEffect(() => {
    if (expired) void loadCandidates(horizon);
  }, [expired, horizon]);

  // Back online after serving a cached copy or an error: try the network again.
  const wasOnline = useRef(online);
  useEffect(() => {
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (!cameBack) return;
    const current = candidatesStore.get()[horizon];
    if (current.fromCache || current.state === "error") void loadCandidates(horizon, { force: true });
  }, [online, horizon]);

  const retry = useCallback(() => {
    void loadCandidates(horizon, { force: true });
  }, [horizon]);

  const { state, fromCache } = candidatesView(entry, usable, expired);

  return useMemo(
    () => ({ data, state, offline: !online, fromCache, expired, retry }),
    [data, state, online, fromCache, expired, retry],
  );
}
