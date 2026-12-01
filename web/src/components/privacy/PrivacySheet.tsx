"use client";

import { useId, useState } from "react";
import { Button } from "@/components/Button";
import { Sheet } from "@/components/Sheet";
import { categoryLabel } from "@/lib/format/labels";
import { usePrivacy } from "@/lib/store/settings";
import { useSignalSummary, useSignalsReady } from "@/lib/store/signals";
import { joinWords, topCategories } from "./explain";
import styles from "./PrivacySheet.module.css";

const LICENCE_URL = "https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/";
const OGL_TORONTO = "Contains information licensed under the Open Government Licence – Toronto.";

function WhyAmISeeingThis({ personalisation }: { personalisation: boolean }) {
  const summary = useSignalSummary();
  const ready = useSignalsReady();
  if (!ready) return <p className={styles.text}>Checking…</p>;
  if (!personalisation) {
    return <p className={styles.text}>Personalisation is off, so the feed is ranked by timing and quality, the same for everyone.</p>;
  }
  const top = topCategories(summary.categoryAffinity, summary.evidence);
  if (!top) {
    return (
      <p className={styles.text}>
        There isn’t enough to go on yet, so the feed is ranked by timing and quality. As you save events, spend time on
        them or follow their links, it leans towards what you like. Scrolling past cards doesn’t count.
      </p>
    );
  }
  // Counted (lib/ranking/signals): saves, time spent on an event's page, and links followed.
  // Impressions are not, so this never claims an interest from scrolling alone.
  return (
    <p className={styles.text}>
      You’ve saved, spent time on or followed links to {joinWords(top.map((c) => categoryLabel(c).toLowerCase()))}{" "}
      events, so those rank a little higher. Timing and quality still come first, and some picks are deliberately
      different.
    </p>
  );
}

export interface PrivacySheetProps {
  open: boolean;
  onClose(): void;
}

/** "⋯ → Privacy" (PRIVACY.md §3): what's kept and where, the controls, and source credits. */
export function PrivacySheet({ open, onClose }: PrivacySheetProps) {
  const { ready, personalisation, setPersonalisation, resetPersonalisation, deleteEverything } = usePrivacy();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const switchId = useId();

  const close = () => {
    setConfirming(false);
    setMessage("");
    onClose();
  };

  const reset = async () => {
    setBusy(true);
    await resetPersonalisation();
    setBusy(false);
    setMessage("Personalisation reset. Your saves are kept.");
  };

  const wipe = async () => {
    setBusy(true);
    await deleteEverything();
    setMessage("Everything was deleted from this device. Restarting…");
    // The store asks for a fresh start: the service worker and its caches are gone.
    window.location.reload();
  };

  return (
    <Sheet open={open} onClose={close} title="Privacy" detent="large">
      <div className={styles.sheet}>
        <section className={styles.section} aria-labelledby={`${switchId}-stored`}>
          <h3 id={`${switchId}-stored`} className={styles.heading}>
            What Afield keeps
          </h3>
          <p className={styles.text}>
            <strong>On this device only:</strong>
          </p>
          <ul className={styles.list}>
            <li>
              Your saved events, with a copy of each one’s title, venue, time and price. To check them for changes, only
              their event ids are sent.
            </li>
            <li>
              Which events you see, open, save, hide or follow to their source, for 180 days, and that you used search
              or filters (never what you typed). This orders the feed on your device and is never sent anywhere.
            </li>
            <li>Your personalisation setting and a random number that reshuffles the feed each day.</li>
            <li>A copy of recent listings and pages, so the app opens offline.</li>
          </ul>
          <p className={styles.text}>
            <strong>On our server:</strong> no accounts and nothing about you. Our host keeps standard request logs
            (page address, status, timing). Your horizon, filters and search words are part of the page address.
          </p>
          <p className={styles.text}>
            No analytics, ads, trackers or fingerprinting. Fonts are served by Afield. This version doesn’t use your
            location.
          </p>
        </section>

        <section className={styles.section} aria-labelledby={`${switchId}-label`}>
          <div className={styles.switchRow}>
            <label id={`${switchId}-label`} htmlFor={switchId} className={styles.heading}>
              Personalise my feed
            </label>
            <input
              id={switchId}
              type="checkbox"
              role="switch"
              className={styles.switch}
              checked={personalisation}
              disabled={!ready || busy}
              aria-describedby={`${switchId}-desc`}
              onChange={(e) => void setPersonalisation(e.target.checked)}
            />
          </div>
          <p id={`${switchId}-desc`} className={styles.text}>
            When off, the feed is the same for everyone and nothing new is recorded except events you hide. What’s already
            kept stays until you reset it.
          </p>
        </section>

        <section className={styles.section} aria-labelledby={`${switchId}-why`}>
          <h3 id={`${switchId}-why`} className={styles.heading}>
            Why am I seeing this?
          </h3>
          <WhyAmISeeingThis personalisation={personalisation} />
        </section>

        <section className={styles.section} aria-labelledby={`${switchId}-controls`}>
          <h3 id={`${switchId}-controls`} className={styles.heading}>
            Start over
          </h3>
          <div className={styles.actions}>
            <Button variant="secondary" disabled={busy} onClick={() => void reset()}>
              Reset personalisation
            </Button>
            <p className={styles.text}>Clears your history on this device. Saves stay.</p>
            {confirming ? (
              <div className={styles.confirm} role="group" aria-label="Confirm delete everything">
                <p className={styles.text}>
                  Delete your saves, history, settings and offline copies from this device? This can’t be undone.
                </p>
                <div className={styles.confirmButtons}>
                  <Button disabled={busy} onClick={() => void wipe()}>
                    Delete everything
                  </Button>
                  <Button variant="quiet" disabled={busy} onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>
                Delete everything…
              </Button>
            )}
          </div>
          <p className={styles.message} role="status">
            {message}
          </p>
        </section>

        <section className={styles.section} aria-labelledby={`${switchId}-credits`}>
          <h3 id={`${switchId}-credits`} className={styles.heading}>
            Sources and credits
          </h3>
          <ul className={styles.list}>
            <li>
              Events from the City of Toronto’s Festivals &amp; Events open data. {OGL_TORONTO}
            </li>
            <li>
              Programs from Toronto Public Library’s events open data, published by the City of Toronto. {OGL_TORONTO}
            </li>
            <li>Neighbourhood boundaries and library branch locations from City of Toronto open data. {OGL_TORONTO}</li>
            <li>Fonts: Fraunces and Instrument Sans (SIL Open Font License). Icons: Lucide (ISC licence).</li>
          </ul>
          <p className={styles.text}>
            <a href={LICENCE_URL} target="_blank" rel="noopener noreferrer" className={styles.link}>
              Open Government Licence – Toronto
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          </p>
          <p className={styles.text}>Each event page names its source and when it was last checked.</p>
        </section>
      </div>
    </Sheet>
  );
}
