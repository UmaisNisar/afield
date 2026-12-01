import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./Cards.module.css";

/*
 * The card types from DESIGN_SYSTEM §6, as presentational components. They hold no data of their
 * own: M3 passes real events in. `media` is the image or a <PosterFallback>; the card reserves its
 * aspect box so nothing shifts while it loads. `save` is the ♡ slot (a <SaveButton>).
 */

interface CardBase {
  href: string;
  title: string;
  /** Time · distance · price, already composed (use <ConfidenceText> for estimates). */
  meta: ReactNode;
}

export interface FeatureCardProps extends CardBase {
  /** One-line reason, e.g. "Worth your Saturday". */
  eyebrow?: string;
  /** Set when the eyebrow states a price fact (a "Free" reason): it carries its state (DESIGN_SYSTEM §8). */
  eyebrowConfidence?: "verified";
  media: ReactNode;
  /** ♡ over the scrim, beside the title (a <SaveButton onImage>). */
  save?: ReactNode;
}

/** "Stop scrolling, look at this." 4:5, bottom scrim, serif title. One per screen. */
export function FeatureCard({ href, title, eyebrow, eyebrowConfidence, meta, media, save }: FeatureCardProps) {
  return (
    <article className={styles.feature}>
      <div className={`${styles.media} ${styles.ratio45}`}>{media}</div>
      <div className={styles.featureText}>
        {eyebrow ? (
            <p className="eyebrow" data-confidence={eyebrowConfidence}>
              {eyebrow}
            </p>
          ) : null}
        <div className={styles.featureRow}>
          <div className={styles.text}>
            <h3 className={`${styles.featureTitle} ${styles.clamp3}`}>
              <Link href={href} className={styles.stretched}>
                {title}
              </Link>
            </h3>
            <p className={styles.featureMeta}>{meta}</p>
          </div>
          {save ? <div className={styles.save}>{save}</div> : null}
        </div>
      </div>
    </article>
  );
}

export interface StandardCardProps extends CardBase {
  media: ReactNode;
  save?: ReactNode;
}

/** Theme carousels. 3:2 image, two-line title, meta, ♡. No container box. */
export function StandardCard({ href, title, meta, media, save }: StandardCardProps) {
  return (
    <article className={styles.standard}>
      <div className={`${styles.media} ${styles.ratio32}`}>{media}</div>
      <div className={styles.textRow}>
        <div className={styles.text}>
          <h3 className={`${styles.cardTitle} ${styles.clamp2}`}>
            <Link href={href} className={styles.stretched}>
              {title}
            </Link>
          </h3>
          <p className={styles.meta}>{meta}</p>
        </div>
        {save ? <div className={styles.save}>{save}</div> : null}
      </div>
    </article>
  );
}

export interface RowCardProps extends CardBase {
  /** 64 × 64 thumbnail: an image or <PosterFallback size="thumb">. */
  thumb: ReactNode;
  save?: ReactNode;
  /** Optional second meta line (e.g. the price), one line, ellipsed. */
  sub?: ReactNode;
}

/** Scan quickly. No container, just a hairline between rows. */
export function RowCard({ href, title, meta, thumb, save, sub }: RowCardProps) {
  return (
    <article className={styles.row}>
      <div className={`${styles.media} ${styles.thumb}`}>{thumb}</div>
      <div className={styles.text}>
        <h3 className={`${styles.cardTitle} ${styles.clamp1}`}>
          <Link href={href} className={styles.stretched}>
            {title}
          </Link>
        </h3>
        <p className={`${styles.meta} ${sub ? styles.oneLine : ""}`}>{meta}</p>
        {sub ? <p className={`${styles.meta} ${styles.oneLine}`}>{sub}</p> : null}
      </div>
      {save ? <div className={styles.save}>{save}</div> : null}
    </article>
  );
}

export interface TicketCardProps {
  href: string;
  title: string;
  /** Large relative time, e.g. "in 40 min" or "on now". */
  startsIn: string;
  /** Usually the walk time, as <ConfidenceText>. */
  detail?: ReactNode;
  /** ♡ in the ticket's top-right corner. */
  save?: ReactNode;
  /** Short text on the stub, e.g. the clock time "7:30". */
  stub?: string;
}

/** Spontaneous ticket: urgency without alarm. Ticket-stub shape with a marquee notch. */
export function TicketCard({ href, title, startsIn, detail, save, stub }: TicketCardProps) {
  return (
    <article className={styles.ticket}>
      <div className={styles.stub} aria-hidden="true">
        {stub ? <span className={styles.stubText}>{stub}</span> : null}
      </div>
      <div className={styles.ticketBody}>
        <p className={styles.startsIn}>{startsIn}</p>
        <h3 className={`${styles.cardTitle} ${styles.clamp2}`}>
          <Link href={href} className={styles.stretched}>
            {title}
          </Link>
        </h3>
        {detail ? <p className={`${styles.meta} ${styles.oneLine}`}>{detail}</p> : null}
      </div>
      {save ? <div className={`${styles.save} ${styles.ticketSave}`}>{save}</div> : null}
    </article>
  );
}
