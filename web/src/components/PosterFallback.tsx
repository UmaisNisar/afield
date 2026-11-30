import type { CSSProperties } from "react";
import styles from "./PosterFallback.module.css";

/** The eight category families (DESIGN_SYSTEM §1). Subcategories never get their own hue. */
export const CATEGORY_FAMILIES = [
  "music",
  "arts",
  "stage",
  "food",
  "outdoors",
  "learn",
  "community",
  "family",
] as const;
export type CategoryFamily = (typeof CATEGORY_FAMILIES)[number];

export interface PosterFallbackProps {
  category: CategoryFamily;
  /** The big Fraunces word, e.g. "Jazz", "Market", "Gallery". */
  word: string;
  venue: string;
  /** Already formatted for display, e.g. "Sat 5 Dec". */
  date: string;
  /**
   * "full": word plus venue and date. "word": the word only, for cards that lay their own text
   * over the poster (Feature). "thumb": 64 px row thumbnails, the hue and first letter only.
   */
  size?: "full" | "word" | "thumb";
  /**
   * Set when glass controls (back, save, more) float over the top of the poster, as on event
   * detail: the word moves down out of the controls' band so the two never overlap.
   */
  clearTop?: boolean;
}

/**
 * Typographic poster for events without a displayable image (DESIGN_SYSTEM §7). It fills its
 * parent's reserved aspect box. Decorative: the card carries the title in text, so it's aria-hidden.
 */
export function PosterFallback({ category, word, venue, date, size = "full", clearTop = false }: PosterFallbackProps) {
  const style = { "--poster-hue": `var(--cat-${category})` } as CSSProperties;
  if (size === "thumb") {
    return (
      <div className={`${styles.poster} ${styles.thumb}`} style={style} aria-hidden="true">
        <span className={styles.initial}>{word.slice(0, 1)}</span>
      </div>
    );
  }
  return (
    <div className={clearTop ? `${styles.poster} ${styles.clearTop}` : styles.poster} style={style} aria-hidden="true">
      <span className={styles.word}>{word}</span>
      {size === "full" ? (
        <span className={styles.meta}>
          <span>{venue}</span>
          <span>{date}</span>
        </span>
      ) : null}
    </div>
  );
}
