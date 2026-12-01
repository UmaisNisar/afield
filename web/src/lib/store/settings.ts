"use client";

/** React hooks over settings-core: privacy controls and the ranking seed. */
import { useMemo, useSyncExternalStore } from "react";
import { dailySeed } from "@/lib/ranking/seed";
import { nextDayBoundary } from "@/lib/time/horizon";
import {
  bumpSeed,
  deleteEverything,
  device,
  loadSettings,
  privacy,
  resetPersonalisation,
  setPersonalisation,
  type PrivacyState,
} from "./settings-core";

export { deleteEverything, resetPersonalisation, setPersonalisation } from "./settings-core";

function subscribePrivacy(fn: () => void) {
  void loadSettings();
  return privacy.subscribe(fn);
}
const serverPrivacy: PrivacyState = { ready: false, personalisation: true };

export function usePrivacy(): {
  ready: boolean;
  personalisation: boolean;
  setPersonalisation(on: boolean): Promise<void>;
  resetPersonalisation(): Promise<void>;
  deleteEverything(): Promise<void>;
} {
  const state = useSyncExternalStore(subscribePrivacy, privacy.get, () => serverPrivacy);
  return useMemo(() => ({ ...state, setPersonalisation, resetPersonalisation, deleteEverything }), [state]);
}

function subscribeDevice(fn: () => void) {
  void loadSettings();
  return device.subscribe(fn);
}
const serverDevice = { ready: false, salt: "", bumps: 0 };

/**
 * The ranking seed: dailySeed(device salt, now) plus this session's pull-to-refresh count. It
 * changes when the going-out day rolls over at 05:00 Toronto (the next render after that).
 * `ready` (an addition to the brief's shape) is false until the salt has loaded: rank once it is
 * true, or the first feed reshuffles when the salt arrives.
 */
export function useDeviceSeed(): { seed: number; bump(): void; ready: boolean } {
  const { ready, salt, bumps } = useSyncExternalStore(subscribeDevice, device.get, () => serverDevice);
  const dayKey = nextDayBoundary(new Date()).getTime();
  return useMemo(
    () => ({ seed: (dailySeed(salt, new Date()) + bumps) >>> 0, bump: bumpSeed, ready }),
    // dayKey is in the list so the seed re-derives when the going-out day rolls over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [salt, bumps, ready, dayKey],
  );
}
