"use client";

import { useId, useState } from "react";
import styles from "./Detail.module.css";

/** Descriptions longer than this start trimmed with a "More" toggle (a length rule, so no measuring and no jump). */
const TRIM_CHARS = 360;

function Paragraphs({ text }: { text: string }) {
  const parts = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <>
      {parts.map((p, i) => (
        <p key={i} className={styles.paragraph}>
          {p}
        </p>
      ))}
    </>
  );
}

export interface AboutSectionProps {
  description: string | null;
  summary: string | null;
  summaryProvenance: string | null;
}

/**
 * About: the source's plain-text description, trimmed with "More". A summary is shown only when
 * present, and an AI-made one is labelled as a summary, never presented as the source's words.
 */
export function AboutSection({ description, summary, summaryProvenance }: AboutSectionProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const long = (description?.length ?? 0) > TRIM_CHARS;
  const aiSummary = summaryProvenance?.startsWith("ai:") ?? false;
  // A source's own summary usually repeats its description: show it only when there's no description.
  const shownSummary = summary && (aiSummary || !description) ? summary : null;
  if (!description && !shownSummary) return null;

  return (
    <section className={styles.section} aria-labelledby={`${id}-h`} data-prose="">
      <h2 id={`${id}-h`} className={styles.sectionLabel}>
        About
      </h2>
      {shownSummary ? (
        <div className={styles.summary}>
          {aiSummary ? <p className={styles.summaryLabel}>Summary, written automatically from the listing</p> : null}
          <p className={styles.paragraph}>{shownSummary}</p>
        </div>
      ) : null}
      {description ? (
        <>
          <div id={`${id}-d`} className={long && !open ? `${styles.description} ${styles.trimmed}` : styles.description}>
            <Paragraphs text={description} />
          </div>
          {long ? (
            <button
              type="button"
              className={styles.textButton}
              aria-expanded={open}
              aria-controls={`${id}-d`}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? "Less" : "More"}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
