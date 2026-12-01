import { familyOf, PosterFallback } from "@/components/PosterFallback";
import type { Category, DisplayImage, SourceKey } from "@/lib/contracts";
import { SOURCE_KEYS } from "@/lib/contracts";
import styles from "./feed.module.css";

const SOURCE_NAMES: Record<string, string> = {
  [SOURCE_KEYS.ticketmaster]: "Ticketmaster",
  [SOURCE_KEYS.city]: "City of Toronto",
  [SOURCE_KEYS.tpl]: "Toronto Public Library",
};

/**
 * The credit shown with an image (DESIGN_SYSTEM §7: always credit): its own credit, or for an
 * event's own image, its source. Cards and the event detail page both use this.
 */
export function creditFor(image: DisplayImage, sources: readonly SourceKey[]): string | null {
  if (image.credit) return image.credit;
  if (image.kind === "event") {
    const name = sources.map((s) => SOURCE_NAMES[s]).find(Boolean);
    return name ? `Image: ${name}` : null;
  }
  return null; // a venue photo without a credit never reaches the UI (contract), but don't invent one
}

export interface EventMediaProps {
  id: string;
  title: string;
  category: Category;
  image: DisplayImage | null;
  sources: readonly SourceKey[];
  /** Poster word (lib/format/labels posterWord) and facts printed on it. */
  word: string;
  venue: string;
  date: string;
  /** "full" (standard, wildcard), "word" (feature: the card prints its own text), "thumb" (rows). */
  size: "full" | "word" | "thumb";
  /** The Feature image: fetched first, never lazy. */
  priority?: boolean;
}

/**
 * Image priority (DESIGN_SYSTEM §7): the event's own image, a credited venue photo, else the
 * typographic poster. It fills the card's reserved aspect box, so nothing shifts while it loads.
 */
export function EventMedia({ id, title, category, image, sources, word, venue, date, size, priority }: EventMediaProps) {
  if (!image) {
    return <PosterFallback category={familyOf(category)} word={word} venue={venue} date={date} size={size} seed={id} />;
  }
  const credit = size === "thumb" ? null : creditFor(image, sources);
  const alt = image.alt ?? (image.kind === "venue" ? `Photo of ${venue}` : `Photo for ${title}`);
  return (
    <>
      {/* Plain <img>: remote hosts vary per source and next/image would need each allowlisted. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={image.url}
        alt={alt}
        width={image.width ?? undefined}
        height={image.height ?? undefined}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : undefined}
        decoding="async"
        style={image.color ? { backgroundColor: image.color } : undefined}
      />
      {credit ? (
        <span className={styles.credit} data-place={size === "word" ? "top" : "bottom"}>
          {credit}
        </span>
      ) : null}
    </>
  );
}
