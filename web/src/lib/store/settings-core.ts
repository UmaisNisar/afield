/**
 * Privacy controls and the device seed (docs/PRIVACY.md §3, RECOMMENDATION_ENGINE §5).
 *
 * settings store keys: "personalisation" (boolean, absent = on), "deviceSalt" (random hex string,
 * never leaves the device), "saves.lastRefresh" (written by saves.ts).
 */
import { observable } from "./external";
import { forgetSurprise } from "@/lib/client/surprise-session";
import { STORES, announce, getDb, onStoreChange } from "./idb";

export interface PrivacyState {
  ready: boolean;
  personalisation: boolean;
}

export const privacy = observable<PrivacyState>({ ready: false, personalisation: true });
export const device = observable<{ ready: boolean; salt: string; bumps: number }>({ ready: false, salt: "", bumps: 0 });

let loading: Promise<void> | null = null;
let watching = false;

/** 128 random bits as hex. Not personal: it only varies this device's feed order. */
function randomSalt(): string {
  const bytes = new Uint8Array(16);
  try {
    crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function reload(): Promise<void> {
  const db = await getDb();
  const personalisation = (await db.get<boolean>("settings", "personalisation")) !== false;
  let salt = await db.get<string>("settings", "deviceSalt");
  if (typeof salt !== "string" || salt.length === 0) {
    salt = randomSalt();
    await db.put("settings", "deviceSalt", salt);
  }
  privacy.set({ ready: true, personalisation });
  device.set({ ...device.get(), ready: true, salt });
}

/** Loads settings once per page (and again when another tab changes them). Never rejects. */
export function loadSettings(): Promise<void> {
  if (!watching) {
    watching = true;
    onStoreChange("settings", () => {
      loading = reload().catch(() => {});
    });
  }
  loading ??= reload().catch(() => {});
  return loading;
}

/** Whether personalisation is on, after settings have loaded. */
export async function personalisationOn(): Promise<boolean> {
  await loadSettings();
  return privacy.get().personalisation;
}

export function getPrivacy(): PrivacyState {
  return privacy.get();
}

export async function setPersonalisation(on: boolean): Promise<void> {
  await loadSettings();
  privacy.set({ ...privacy.get(), personalisation: on });
  await (await getDb()).put("settings", "personalisation", on);
  announce(["settings"]);
}

/**
 * Wipes the interaction log. The profile, the bandit's counts and "Why am I seeing this" are all
 * folded from it, so nothing learned survives. Also forgets what the Surprise sheet has shown this
 * session and drops the set it dealt. Saves and settings stay.
 */
export async function resetPersonalisation(): Promise<void> {
  await (await getDb()).clear(["signals"]);
  forgetSurprise();
  announce(["signals"], true);
}

/**
 * Wipes everything this app keeps on the device: saves, signals, settings (a new device salt is
 * made), snapshots, Cache Storage and sessionStorage, and unregisters the service worker so the
 * next load reinstalls it with fresh caches. The UI should reload the app afterwards.
 */
export async function deleteEverything(): Promise<void> {
  await (await getDb()).clear(STORES);
  // Unregister first: a live worker could otherwise write a fresh runtime/pages cache entry
  // between the cache wipe and its own removal.
  try {
    const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(registrations.map((r) => r.unregister()));
  } catch {
    // No service worker support.
  }
  try {
    if (typeof caches !== "undefined") {
      await Promise.all((await caches.keys()).map((name) => caches.delete(name)));
    }
  } catch {
    // Cache Storage unavailable (e.g. insecure context): nothing to wipe there.
  }
  try {
    sessionStorage.clear();
  } catch {
    // No sessionStorage (private mode, tests).
  }
  device.set({ ready: false, salt: "", bumps: 0 });
  loading = null;
  announce(STORES, true); // every store module reloads (now empty); settings reloads too
  await loadSettings();
}

export function bumpSeed(): void {
  const current = device.get();
  device.set({ ...current, bumps: current.bumps + 1 });
}

/** Tests only. */
export function resetSettingsForTests(): void {
  loading = null;
  watching = false;
  privacy.set({ ready: false, personalisation: true });
  device.set({ ready: false, salt: "", bumps: 0 });
}
