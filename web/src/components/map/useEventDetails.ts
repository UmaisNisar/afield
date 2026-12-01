"use client";

/**
 * Places for events that aren't in the horizon's candidates: a saved event further out, or the
 * `?e=` event. One GET /api/e/{id} each (CDN-cached, and the service worker keeps a copy for
 * offline), at most MAX_FETCH per screen, a few at a time. Remembered for the page's life.
 */
import { useEffect, useState } from "react";
import { fromDetail, isEventDetail, type MapEvent } from "@/lib/map/events";

const MAX_FETCH = 60;
const CONCURRENCY = 4;

/** id → the event (null: it has no place, or is gone). Absent = not fetched yet. */
const cache = new Map<string, MapEvent | null>();
const inFlight = new Map<string, Promise<void>>();
/** Tried this page life (also when it failed offline), so "loading" ends. */
const attempted = new Set<string>();

async function fetchOne(id: string): Promise<void> {
  try {
    const res = await fetch(`/api/e/${encodeURIComponent(id)}`);
    if (res.status === 404) {
      cache.set(id, null);
      return;
    }
    if (!res.ok) return; // not cached: a later visit tries again
    const body: unknown = await res.json();
    cache.set(id, isEventDetail(body) ? fromDetail(body) : null);
  } catch {
    // Offline or aborted: leave it unknown.
  }
}

function load(id: string): Promise<void> {
  let p = inFlight.get(id);
  if (!p) {
    p = fetchOne(id).finally(() => {
      inFlight.delete(id);
      attempted.add(id);
    });
    inFlight.set(id, p);
  }
  return p;
}

export interface EventDetails {
  /** Fetched events with a place, in the order of `ids`. */
  events: MapEvent[];
  /** Still fetching some of them. */
  loading: boolean;
}

export function useEventDetails(ids: readonly string[]): EventDetails {
  const key = ids.slice(0, MAX_FETCH).join(",");
  const [, setVersion] = useState(0);

  useEffect(() => {
    const wanted = key ? key.split(",") : [];
    const missing = wanted.filter((id) => !cache.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    const queue = [...missing];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        await load(id);
        if (!cancelled) setVersion((v) => v + 1);
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    return () => {
      cancelled = true;
    };
  }, [key]);

  const wanted = key ? key.split(",") : [];
  const events = wanted.map((id) => cache.get(id)).filter((e): e is MapEvent => !!e);
  return { events, loading: wanted.some((id) => !cache.has(id) && !attempted.has(id)) };
}
