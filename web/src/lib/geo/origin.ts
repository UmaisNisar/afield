"use client";

/** React side of origin-core: where distances are measured from. */
import { useMemo, useSyncExternalStore } from "react";
import { walkEstimate, type LatLng, type WalkEstimate } from "./distance";
import {
  loadOrigin,
  originState,
  requestLocation,
  setStartFrom,
  turnLocationOff,
  type OriginState,
} from "./origin-core";

export type { LocationStatus, Origin, OriginState } from "./origin-core";

function subscribe(fn: () => void) {
  void loadOrigin();
  return originState.subscribe(fn);
}
const SERVER: OriginState = { ready: false, status: "off", startFrom: null, origin: null };

export function useOrigin(): OriginState & {
  requestLocation(): Promise<void>;
  turnLocationOff(): Promise<void>;
  setStartFrom(id: string | null): Promise<void>;
} {
  const state = useSyncExternalStore(subscribe, originState.get, () => SERVER);
  return useMemo(() => ({ ...state, requestLocation, turnLocationOff, setStartFrom }), [state]);
}

/** The walk estimate from the current origin, or null (no origin, or the place has no coordinates). */
export function walkFrom(origin: OriginState["origin"], to: Partial<LatLng> | null | undefined): WalkEstimate | null {
  if (!origin || !to || typeof to.lat !== "number" || typeof to.lng !== "number") return null;
  return walkEstimate(origin.point, { lat: to.lat, lng: to.lng });
}
