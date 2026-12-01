import type { CSSProperties } from "react";
import type { Category } from "@/lib/contracts";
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

const FAMILY_OF: Record<Category, CategoryFamily> = {
  "music-nightlife": "music",
  "arts-exhibitions": "arts",
  "stage-screen": "stage",
  "food-markets": "food",
  "outdoors-active": "outdoors",
  "learn-make": "learn",
  "community-culture": "community",
  family: "family",
};

/** The poster/token family for a contract category. */
export function familyOf(category: Category): CategoryFamily {
  return FAMILY_OF[category];
}

/** Layouts: where the word and the facts sit. "word" posters only use the word-on-top ones. */
const LAYOUTS = ["classic", "grounded", "framed", "split"] as const;
const WORD_TOP_LAYOUTS = ["classic", "framed"] as const;
const TEXTURES = ["glow", "arcs", "hatch", "dots"] as const;
/** How much ink is mixed into the hue: darker only, so white text keeps its contrast. */
const TONES = ["0%", "9%", "18%"] as const;

/** FNV-1a: a small, stable hash so the same event always gets the same poster. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pick<T>(list: readonly T[], n: number): T {
  return list[n % list.length] as T;
}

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
  /**
   * Usually the event id. When set, the layout, texture and tone are chosen from it, so posters
   * vary across a feed but one event always looks the same. Without it: the classic layout.
   */
  seed?: string;
}

/**
 * Typographic poster for events without a displayable image (DESIGN_SYSTEM §7). It fills its
 * parent's reserved aspect box. Decorative: the card carries the title in text, so it's aria-hidden.
 * Everything on it is a fact we hold (category word, venue, date) or pure graphics; nothing is
 * meant to look like a photo.
 */
export function PosterFallback({
  category,
  word,
  venue,
  date,
  size = "full",
  clearTop = false,
  seed,
}: PosterFallbackProps) {
  const h = seed ? hash(seed) : 0;
  const layout = !seed || clearTop ? "classic" : size === "word" ? pick(WORD_TOP_LAYOUTS, h) : pick(LAYOUTS, h);
  const texture = seed ? pick(TEXTURES, h >>> 3) : "glow";
  const tone = seed ? pick(TONES, h >>> 7) : "0%";
  const style = { "--poster-hue": `var(--cat-${category})`, "--poster-tone": tone } as CSSProperties;
  const length = word.length <= 6 ? "short" : word.length <= 10 ? "medium" : "long";

  if (size === "thumb") {
    return (
      <div className={`${styles.poster} ${styles.thumb}`} data-texture={texture} style={style} aria-hidden="true">
        <span className={styles.initial}>{word.slice(0, 1)}</span>
      </div>
    );
  }
  return (
    <div
      className={clearTop ? `${styles.poster} ${styles.clearTop}` : styles.poster}
      data-layout={layout}
      data-texture={texture}
      data-size={size}
      style={style}
      aria-hidden="true"
    >
      {layout === "grounded" && size === "full" ? <span className={styles.dateTop}>{date}</span> : null}
      <span className={styles.word} data-length={length}>
        {word}
      </span>
      {size === "full" ? (
        <span className={styles.meta}>
          <span className={styles.venue}>{venue}</span>
          {layout === "grounded" ? null : <span>{date}</span>}
        </span>
      ) : null}
    </div>
  );
}
