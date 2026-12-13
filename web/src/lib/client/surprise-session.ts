/**
 * Event ids the Surprise sheet has shown in this browser session (UX_DESIGN §3.5: Shuffle never
 * repeats one). sessionStorage only, so they go when the tab closes. Delete everything clears
 * sessionStorage; Reset personalisation removes this key. Every access is guarded: private mode
 * or blocked storage just means nothing is remembered.
 */
export const SURPRISE_SHOWN_KEY = "afield.surprise.shown";
/** Oldest dropped first past this (a session never gets near it). */
const MAX_IDS = 500;
const MAX_ID_LENGTH = 64;

export function readShown(): Set<string> {
  try {
    const raw = sessionStorage.getItem(SURPRISE_SHOWN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= MAX_ID_LENGTH));
  } catch {
    return new Set();
  }
}

export function addShown(ids: readonly string[]): void {
  try {
    const all = [...readShown(), ...ids.filter((id) => id.length <= MAX_ID_LENGTH)];
    sessionStorage.setItem(SURPRISE_SHOWN_KEY, JSON.stringify([...new Set(all)].slice(-MAX_IDS)));
  } catch {
    // Nothing remembered: Shuffle may repeat after a reload.
  }
}

/*
 * Bumped by Reset personalisation: a set dealt with the old profile is dropped and redrawn on the
 * next open instead of staying up to 30 minutes.
 */
let resets = 0;
const listeners = new Set<() => void>();
export const surpriseResets = {
  get: (): number => resets,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** Reset personalisation: forget what was shown and drop the dealt set. */
export function forgetSurprise(): void {
  clearShown();
  resets += 1;
  for (const fn of listeners) fn();
}

export function clearShown(): void {
  try {
    sessionStorage.removeItem(SURPRISE_SHOWN_KEY);
  } catch {
    // No sessionStorage.
  }
}
