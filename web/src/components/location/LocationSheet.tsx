"use client";

import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/Button";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/Sheet";
import { useOrigin, type LocationStatus } from "@/lib/geo/origin";
import { originState } from "@/lib/geo/origin-core";
import { NEIGHBOURHOOD_POINTS, UNION_STATION, type StartPoint } from "@/lib/geo/start-points";
import styles from "./LocationSheet.module.css";

/*
 * Where distances are measured from (MAP_AND_LOCATION §2). The OS location prompt only ever comes
 * from the "Use my location" tap, after the one-line pre-prompt. Denied, unavailable or outside
 * Toronto, the person picks a "Start from" point instead. Fixed detent with internal scroll; the
 * status box has a fixed height, so nothing below it moves between states.
 */

export type LocationReason = "locate" | "walk" | "nearby";

export interface LocationSheetProps {
  open: boolean;
  onClose(): void;
  reason: LocationReason;
  /**
   * Called once there is an origin from this sheet (a fix inside Toronto, or a start point picked),
   * just before it closes, so the opener can finish what was asked (e.g. apply the walk filter).
   */
  onReady?(): void;
}

const LEAD: Record<LocationReason, string> = {
  walk: "To show what’s within walking distance, Afield needs a starting point.",
  nearby: "To find free things close by, Afield needs a starting point.",
  locate: "Walk times are measured from your starting point.",
};

const PRE_PROMPT = "To show walk times from where you are. It stays on your phone.";

/** Lower case, no accents, punctuation as spaces: "yonge st clair" finds "Yonge-St.Clair". */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const ALL_POINTS: readonly StartPoint[] = [UNION_STATION, ...NEIGHBOURHOOD_POINTS];
const FOLDED = ALL_POINTS.map((p) => ({ point: p, key: fold(p.name) }));

function StatusText({ status, onTurnOff }: { status: LocationStatus; onTurnOff(): void }) {
  switch (status) {
    case "locating":
      return <>Finding where you are…</>;
    case "on":
      return (
        <>
          Using where you are now, to about 100 m. Walk times are estimates.{" "}
          <button type="button" className={styles.inline} onClick={onTurnOff}>
            Turn off
          </button>
        </>
      );
    case "denied":
      return (
        <>
          Location is blocked for Afield. On iPhone, allow it in Settings → Privacy &amp; Security → Location Services
          → Safari Websites, then try again. Or start from a place below.
        </>
      );
    case "unavailable":
      return <>Couldn’t find where you are. Try again, or start from a place below.</>;
    case "outside":
      return (
        <>
          <strong className={styles.strong}>Browsing Toronto.</strong> You’re more than 30 km away, so walk times from
          where you are are hidden. Start from a place below instead.
        </>
      );
    case "off":
      return null;
  }
}

const BUTTON_LABEL: Record<LocationStatus, string> = {
  off: "Use my location",
  locating: "Finding you…",
  on: "Update my location",
  denied: "Try again",
  unavailable: "Try again",
  outside: "Try again",
};

export function LocationSheet({ open, onClose, reason, onReady }: LocationSheetProps) {
  const { ready, status, startFrom, requestLocation, setStartFrom, turnLocationOff } = useOrigin();
  const [filter, setFilter] = useState("");
  const id = useId();

  // Whether there was an origin when the sheet opened, and whether onReady already ran since.
  const hadOrigin = useRef(false);
  const readyCalled = useRef(false);
  const locating = useRef(false);
  useEffect(() => {
    if (!open) return;
    hadOrigin.current = originState.get().origin !== null;
    readyCalled.current = false;
  }, [open]);

  const callReady = () => {
    if (readyCalled.current) return;
    readyCalled.current = true;
    onReady?.();
  };

  // Closing however it closes (Escape, ×, backdrop, after a keyboard choice): if this sheet gave
  // the person an origin they didn't have, the opener still gets to finish ("Near me" filters).
  const close = () => {
    if (!hadOrigin.current && originState.get().origin !== null) callReady();
    setFilter("");
    onClose();
  };

  const finish = () => {
    callReady();
    close();
  };

  // Only from this tap: the browser shows its prompt (if it hasn't been answered) right here.
  // The ref (not the rendered status) stops a double tap starting a second request.
  const locate = async () => {
    if (locating.current || originState.get().status === "locating") return;
    locating.current = true;
    try {
      await requestLocation();
    } finally {
      locating.current = false;
    }
    if (originState.get().status === "on") finish();
  };

  const pick = (point: StartPoint | null, pointer: boolean) => {
    void setStartFrom(point?.id ?? null).then(() => {
      if (point && pointer) finish();
    });
  };

  const folded = fold(filter);
  const list = useMemo(
    () => (folded ? FOLDED.filter((f) => f.key.includes(folded)).map((f) => f.point) : ALL_POINTS),
    [folded],
  );

  return (
    <Sheet open={open} onClose={close} title="Starting point" detent="large">
      <div className={styles.sheet} data-testid="location-sheet" data-status={ready ? status : "loading"}>
        <p className={styles.lead}>{LEAD[reason]}</p>

        <section className={styles.locate} aria-labelledby={`${id}-gps`}>
          <h3 id={`${id}-gps`} className="visually-hidden">
            Your location
          </h3>
          <p className={styles.prePrompt}>{PRE_PROMPT}</p>
          <Button
            variant="secondary"
            className={styles.locateButton}
            aria-disabled={status === "locating" || !ready || undefined}
            onClick={() => void locate()}
          >
            <Icon name="locate" size={20} />
            {BUTTON_LABEL[status]}
          </Button>
          <p className={styles.status} role="status" data-testid="location-status">
            <StatusText status={status} onTurnOff={() => void turnLocationOff()} />
          </p>
        </section>

        <section className={styles.start} aria-labelledby={`${id}-start`}>
          <div className={styles.toolbar}>
            <h3 id={`${id}-start`} className={styles.heading}>
              Or start from
            </h3>
            {startFrom ? (
              <button type="button" className={styles.clear} onClick={() => pick(null, false)}>
                Clear
              </button>
            ) : null}
          </div>
          <div className={styles.field}>
            <Icon name="search" size={20} />
            <label htmlFor={`${id}-filter`} className="visually-hidden">
              Find a neighbourhood
            </label>
            <input
              id={`${id}-filter`}
              className={styles.input}
              type="search"
              value={filter}
              placeholder="Find a neighbourhood"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              maxLength={60}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setFilter(e.target.value)}
            />
          </div>
          <fieldset className={styles.options}>
            <legend className="visually-hidden">Measure walks from</legend>
            {list.map((p) => {
              const checked = startFrom?.id === p.id;
              return (
                <label key={p.id} className={styles.option} data-start-id={p.id}>
                  <input
                    type="radio"
                    name={`${id}-start`}
                    className={styles.radio}
                    checked={checked}
                    // Arrow keys and Space fire click too (detail 0): they choose and keep the
                    // sheet open; a tap (detail > 0) chooses and closes.
                    onChange={() => {}}
                    onClick={(e) => pick(p, e.detail > 0)}
                  />
                  <span className={styles.name}>{p.name}</span>
                  {checked ? (
                    <span className={styles.current}>
                      <Icon name="check" size={16} />
                      <span className="visually-hidden">current</span>
                    </span>
                  ) : null}
                </label>
              );
            })}
          </fieldset>
          {list.length === 0 ? <p className={styles.note}>No neighbourhood matches “{filter.trim()}”.</p> : null}
          <p className={styles.note}>
            Walk times are straight-line estimates plus 30 % for streets, at 4.8 km/h. Your choice stays on this phone.
          </p>
        </section>
      </div>
    </Sheet>
  );
}
