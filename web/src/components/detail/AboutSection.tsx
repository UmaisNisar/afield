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

/** M7: the label over a summary whose provenance is `ai:…` (UX_DESIGN §3.2). */
export const AI_SUMMARY_LABEL = "Summary written by AI from the listing";

/**
 * About: the source's plain-text description, trimmed with "More". A summary is shown only when
 * present, and an AI-made one is labelled as a summary, never presented as the source's words: a
 * label line, then the text set quieter (italic, inset rule) than source text. It is at most 140
 * characters with no toggle, so nothing moves (hard rule 6).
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
      {shownSummary && aiSummary ? (
        <div className={`${styles.summary} ${styles.aiSummary}`} data-provenance="ai" data-testid="ai-summary">
          <p className={styles.summaryLabel}>{AI_SUMMARY_LABEL}</p>
          <p className={`${styles.paragraph} ${styles.aiText}`}>{shownSummary}</p>
        </div>
      ) : shownSummary ? (
        <div className={styles.summary}>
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
