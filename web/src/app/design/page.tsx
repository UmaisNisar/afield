import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Button } from "@/components/Button";
import { Chip } from "@/components/Chip";
import { CircleButton } from "@/components/CircleButton";
import { ConfidenceText } from "@/components/ConfidenceText";
import { CATEGORY_FAMILIES, PosterFallback, type CategoryFamily } from "@/components/PosterFallback";
import { SaveButton } from "@/components/SaveButton";
import { FeatureCard, RowCard, StandardCard, TicketCard } from "@/components/cards/Cards";
import styles from "./design.module.css";

export const metadata: Metadata = { title: "Style guide", robots: { index: false, follow: false } };

/*
 * Living style guide. Everything below the token tables is SAMPLE CONTENT, written here and only
 * here: placeholder titles at a made-up "Example Hall". No real events, venues or prices.
 */

const COLOURS: ReadonlyArray<[token: string, hex: string, use: string]> = [
  ["--paper", "#F5EFE6", "App background"],
  ["--paper-raised", "#FBF8F3", "Cards, sheets"],
  ["--paper-sunk", "#ECE4D8", "Wells, placeholders"],
  ["--ink", "#1C1915", "Headlines, text"],
  ["--ink-2", "#4A443C", "Secondary text"],
  ["--ink-3", "#6F675C", "Meta, captions"],
  ["--accent", "#BF3F22", "Primary action, ✦"],
  ["--lake", "#1E5A6A", "Links, water"],
  ["--ravine", "#4B7447", "Outdoor, free"],
  ["--marquee", "#E3A03A", "Starts soon (fill only)"],
];

const CATEGORY_WORDS: Record<CategoryFamily, string> = {
  music: "Jazz",
  arts: "Gallery",
  stage: "Theatre",
  food: "Market",
  outdoors: "Ravine",
  learn: "Workshop",
  community: "Festival",
  family: "Puppets",
};

const SAMPLE_VENUE = "Example Hall";
const SAMPLE_DATE = "Sat 5 Dec";
const SAMPLE_HREF = "/design#cards";
/** Sample seeds chosen to show each layout, texture and tone; real cards seed with the event id. */
const SEEDS: ReadonlyArray<[seed: string, category: CategoryFamily]> = [
  ["sample-a", "music"],
  ["sample-b", "stage"],
  ["sample-c", "learn"],
  ["sample-d", "community"],
  ["sample-e", "outdoors"],
  ["sample-f", "family"],
];

function Section({ id, title, sample = false, children }: { id: string; title: string; sample?: boolean; children: ReactNode }) {
  return (
    <section id={id} className={styles.section} aria-labelledby={`${id}-title`}>
      <div className={styles.sectionHead}>
        <h2 id={`${id}-title`} className={styles.sectionTitle}>
          {title}
        </h2>
        {sample ? <span className={styles.sampleTag}>Sample content</span> : null}
      </div>
      {children}
    </section>
  );
}

const poster = (category: CategoryFamily, size: "full" | "word" | "thumb" = "full") => (
  <PosterFallback category={category} word={CATEGORY_WORDS[category]} venue={SAMPLE_VENUE} date={SAMPLE_DATE} size={size} />
);

export default function DesignPage() {
  return (
    <main className={`column ${styles.screen}`}>
      <h1 className="hero-title">Style guide</h1>
      <p className={styles.lede}>
        The Afield design system, rendered from the real tokens and components. Anything marked “Sample content” is
        placeholder text, not a real event.
      </p>

      <Section id="colour" title="Colour">
        <ul className={styles.swatches}>
          {COLOURS.map(([token, hex, use]) => (
            <li key={token} className={styles.swatch}>
              <span className={styles.chipColour} style={{ background: `var(${token})` }} aria-hidden="true" />
              <code>{token}</code>
              <span className={styles.small}>
                {hex} · {use}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="type" title="Type scale">
        <div className={styles.stack}>
          <p className="hero-title">Hero 34 · Fraunces</p>
          <p className={styles.tFeature}>Feature 28 · Fraunces</p>
          <p className={styles.tTitle}>Title 22 · Fraunces</p>
          <p className={styles.tCard}>Card 17 · Instrument Sans</p>
          <p>Body 16 · Instrument Sans, for descriptions.</p>
          <p className={styles.tMeta}>Meta 14 · 7:30 pm · 1.2 km · $25</p>
          <p className="eyebrow">Micro 12 · use rarely</p>
        </div>
      </Section>

      <Section id="controls" title="Buttons and chips">
        <div className={styles.wrap}>
          <Button>Get tickets</Button>
          <Button variant="secondary">Show on map</Button>
          <Button variant="quiet">More</Button>
          <Button disabled>Unavailable</Button>
        </div>
        <div className={styles.wrap}>
          <Chip pressed={false}>Free</Chip>
          <Chip pressed>Under $25</Chip>
          <Chip>More</Chip>
        </div>
      </Section>

      <Section id="glass" title="Glass circles over imagery" sample>
        <div className={`${styles.glassDemo}`}>
          <PosterFallback category="stage" word={CATEGORY_WORDS.stage} venue={SAMPLE_VENUE} date={SAMPLE_DATE} clearTop />
          <div className={styles.glassRow}>
            <CircleButton icon="close" label="Sample: close" glass />
            <span className={styles.glassRight}>
              <SaveButton title="sample event" glass />
              <CircleButton icon="more" label="Sample: more" glass />
            </span>
          </div>
        </div>
      </Section>

      <Section id="confidence" title="Confidence states" sample>
        <ul className={styles.list}>
          <li>
            <ConfidenceText state="verified">Example Lot 1 · 140 m</ConfidenceText>
          </li>
          <li>
            <ConfidenceText state="estimated" firstUse>
              12 min walk
            </ConfidenceText>
          </li>
          <li>
            <ConfidenceText state="unknown">Parking not listed nearby</ConfidenceText>
          </li>
        </ul>
      </Section>

      <Section id="posters" title="Poster fallback" sample>
        <ul className={styles.posterGrid}>
          {CATEGORY_FAMILIES.map((c) => (
            <li key={c} className={styles.posterCell}>
              {poster(c)}
            </li>
          ))}
        </ul>
      </Section>

      <Section id="poster-variants" title="Poster variants (seeded per event)" sample>
        <ul className={styles.posterGrid}>
          {SEEDS.map(([seed, c]) => (
            <li key={seed} className={styles.posterCell}>
              <PosterFallback
                category={c}
                word={CATEGORY_WORDS[c]}
                venue={SAMPLE_VENUE}
                date={SAMPLE_DATE}
                seed={seed}
              />
            </li>
          ))}
        </ul>
      </Section>

      <Section id="cards" title="Cards" sample>
        <div className={styles.stack}>
          <FeatureCard
            href={SAMPLE_HREF}
            eyebrow="Sample reason line"
            title="Sample feature title"
            meta={`${SAMPLE_DATE} · 8 pm · ${SAMPLE_VENUE}`}
            media={poster("music", "word")}
          />
          <div className={styles.carousel}>
            <StandardCard
              href={SAMPLE_HREF}
              title="Sample standard card with a title long enough to wrap onto two lines"
              meta={`${SAMPLE_DATE} · Free`}
              media={poster("food")}
              save={<SaveButton title="sample standard card" />}
            />
            <StandardCard
              href={SAMPLE_HREF}
              title="Second sample card"
              meta={`${SAMPLE_DATE} · Price not listed`}
              media={poster("arts")}
              save={<SaveButton title="second sample card" defaultSaved />}
            />
          </div>
          <div>
            {(["outdoors", "learn", "community"] as const).map((c, i) => (
              <RowCard
                key={c}
                href={SAMPLE_HREF}
                title={`Sample row ${i + 1}`}
                meta={
                  <>
                    7:30 pm · <ConfidenceText state="estimated">{8 + i * 4} min walk</ConfidenceText>
                  </>
                }
                thumb={poster(c, "thumb")}
                save={<SaveButton title={`sample row ${i + 1}`} />}
              />
            ))}
          </div>
          <TicketCard
            href={SAMPLE_HREF}
            startsIn="in 40 min"
            stub="7:30"
            title="Sample spontaneous ticket"
            detail={<ConfidenceText state="estimated">12 min walk</ConfidenceText>}
            save={<SaveButton title="sample ticket" />}
          />
        </div>
      </Section>
    </main>
  );
}
