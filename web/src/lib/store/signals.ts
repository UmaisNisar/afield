"use client";

/** React side of the signal log: record, and the folded summary the ranker reads. */
import { useMemo, useSyncExternalStore } from "react";
import { summariseSignals } from "@/lib/ranking/signals";
import type { SignalSummary } from "@/lib/ranking/types";
import { loadSignals, signalLog, type SignalLogState } from "./signals-core";

export { recordSignal } from "./signals-core";

function subscribe(fn: () => void) {
  void loadSignals();
  return signalLog.subscribe(fn);
}
const serverLog: SignalLogState = { ready: false, log: [] };

/** Re-folds when the log changes (this tab or another). Before the log loads, folds an empty log. */
export function useSignalSummary(now?: Date): SignalSummary {
  const { log } = useSyncExternalStore(subscribe, signalLog.get, () => serverLog);
  const nowMs = now?.getTime();
  return useMemo(() => summariseSignals(log, nowMs === undefined ? new Date() : new Date(nowMs)), [log, nowMs]);
}

/** True once the log has loaded from the device (rank after this to avoid a reshuffle). */
export function useSignalsReady(): boolean {
  return useSyncExternalStore(subscribe, () => signalLog.get().ready, () => false);
}
