"use client";

/** React side of saves: every mounted hook (and every tab) sees the same list. */
import { useMemo, useSyncExternalStore } from "react";
import type { SavedEvent } from "@/lib/contracts";
import { loadSaves, refresh, remove, restore, savesState, toggle, type SavesState } from "./saves-core";

export type { SaveSignalFields, SaveSnapshot } from "./saves-core";

function subscribe(fn: () => void) {
  void loadSaves();
  return savesState.subscribe(fn);
}
const serverState: SavesState = { ready: false, saved: [], lastRefresh: null };

export function useSaves(): {
  ready: boolean;
  saved: SavedEvent[];
  isSaved(id: string): boolean;
  toggle: typeof toggle;
  remove: typeof remove;
  restore: typeof restore;
  refresh: typeof refresh;
  lastRefresh: number | null;
} {
  const state = useSyncExternalStore(subscribe, savesState.get, () => serverState);
  return useMemo(() => {
    const ids = new Set(state.saved.map((s) => s.id));
    return {
      ready: state.ready,
      saved: state.saved,
      isSaved: (id: string) => ids.has(id),
      toggle,
      remove,
      restore,
      refresh,
      lastRefresh: state.lastRefresh,
    };
  }, [state]);
}
