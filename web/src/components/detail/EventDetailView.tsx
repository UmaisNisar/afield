import { ConfidenceText } from "@/components/ConfidenceText";
import { PosterFallback, familyOf } from "@/components/PosterFallback";
import { creditFor } from "@/components/feed/EventMedia";
import type { EventDetail, EventStatus } from "@/lib/contracts";
import { formatPrice } from "@/lib/format/price";
import { accessibilityLabel, bookingLabel, categoryLabel, posterWord } from "@/lib/format/labels";
import { formatDayHeading } from "@/lib/format/time";
import { AboutSection } from "./AboutSection";
import { DetailHero } from "./DetailHero";
import { DetailIcon } from "./DetailIcon";
import { DetailSignals } from "./DetailSignals";
import { PrimaryAction } from "./PrimaryAction";
import { VerifiedLine } from "./VerifiedLine";
import { WhenSection } from "./WhenSection";
import styles from "./Detail.module.css";

/*
 * Event detail, top to bottom per UX_DESIGN §3.2 (M3: no map, walking, transit, parking or
 * nearby yet). Every block renders only the facts we hold: a missing field is simply absent.
 * Server-rendered; the client islands (hero controls, When, About, the link) work offline once
 * the page is in the service worker's cache.
 */

const STATUS_BANNERS: Partial<Record<EventStatus, { title: string; body: string }>> = {
  cancelled: { title: "Cancelled", body: "The source lists this event as cancelled." },
  postponed: { title: "Postponed", body: "The source lists this event as postponed. Check the source for new dates." },
  sold_out: { title: "Sold out", body: "The source lists this event as sold out." },
  moved_online: { title: "Moved online", body: "The source says this now happens online. Check the source for how to join." },
  unlisted: { title: "No longer listed", body: "The source no longer lists this event." },
};

/** Apple Maps with the destination only: no starting point, so no user location is involved. */
export function appleMapsUrl(event: Pick<EventDetail, "lat" | "lng" | "venue" | "venueAddress" | "title">): string | null {
  const params = new URLSearchParams();
  if (event.lat !== null && event.lng !== null) {
    params.set("ll", `${event.lat},${event.lng}`);
    params.set("q", event.venue ?? event.title);
  } else if (event.venueAddress) {
    params.set("address", event.venueAddress);
    params.set("q", event.venue ?? event.venueAddress);
  } else {
    return null;
  }
  return `https://maps.apple.com/?${params.toString()}`;
}

function primaryLink(event: EventDetail): { href: string; label: string } | null {
  if (event.ticketUrl) return { href: event.ticketUrl, label: "Get tickets" };
  const source = event.sources.find((s) => s.url && s.url === event.primaryUrl) ?? event.sources.find((s) => s.url);
  const href = event.primaryUrl ?? source?.url ?? null;
  if (!href) return null;
  const name = source?.name ?? event.sources[0]?.name;
  return { href, label: name ? `View on ${name}` : "View at the source" };
}

function Banner({ event, hasUpcoming }: { event: EventDetail; hasUpcoming: boolean }) {
  const banner =
    STATUS_BANNERS[event.status] ??
    (hasUpcoming ? null : { title: "No upcoming dates", body: "Every listed date for this event has passed." });
  if (!banner) return null;
  return (
    <div className={styles.banner} data-status={event.status}>
      <p className={styles.bannerTitle}>{banner.title}</p>
      <p>{banner.body}</p>
    </div>
  );
}

export function EventDetailView({ event, renderedAt }: { event: EventDetail; renderedAt: string }) {
  const next = event.slots[0] ?? null;
  const price = formatPrice(event.price);
  const maps = appleMapsUrl(event);
  const location = [event.venue, event.venueAddress].filter(Boolean).join(", ") || null;
  const link = primaryLink(event);
  const accessibility = (event.facts.accessibility ?? []).map(accessibilityLabel).filter((l): l is string => !!l);
  const booking = event.facts.booking ? bookingLabel(event.facts.booking) : null;
  const languages = event.facts.languages?.filter(Boolean) ?? [];
  const hasFacts = !!event.facts.age || !!booking || accessibility.length > 0 || languages.length > 0;
  const attributions = [...new Set(event.sources.map((s) => s.attribution).filter((a): a is string => !!a))];

  // The same credit rule as the cards: the image's own credit, else its source for an event image.
  const credit = event.image ? creditFor(event.image, event.sources.map((s) => s.key)) : null;
  const media = event.image ? (
    // Plain <img>: allowed hosts vary by source and the CSP already limits images to https.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={event.image.url}
      alt={event.image.alt ?? `Photo for ${event.title}`}
      width={event.image.width ?? undefined}
      height={event.image.height ?? undefined}
      style={event.image.color ? { backgroundColor: event.image.color } : undefined}
      fetchPriority="high"
    />
  ) : (
    <PosterFallback
      category={familyOf(event.category)}
      word={posterWord(event)}
      venue={event.venue ?? ""}
      date={next ? formatDayHeading(new Date(next.start)) : ""}
      clearTop
      seed={event.id}
    />
  );

  return (
    <main className={styles.screen}>
      <DetailSignals eventId={event.id} category={event.category} venue={event.venue} />
      <DetailHero
        media={media}
        snapshot={{
          id: event.id,
          slug: event.slug,
          title: event.title,
          category: event.category,
          venue: event.venue,
          neighbourhood: event.neighbourhood,
          next,
          price: event.price,
        }}
      />
      {credit ? <p className={`column ${styles.credit}`}>{credit}</p> : null}

      <div className={`column ${styles.body}`}>
        <header className={styles.header}>
          <p className={styles.category}>{categoryLabel(event.category)}</p>
          <h1 className={styles.title}>{event.title}</h1>
        </header>

        <Banner event={event} hasUpcoming={event.slots.length > 0} />

        <WhenSection
          eventId={event.id}
          slug={event.slug}
          title={event.title}
          slots={event.slots}
          location={location}
          canAddToCalendar={event.status !== "cancelled" && event.status !== "postponed"}
          renderedAt={renderedAt}
        />

        {event.venue || event.venueAddress || event.neighbourhood ? (
          <section className={styles.section} aria-labelledby="where-h">
            <h2 id="where-h" className={styles.sectionLabel}>
              Where
            </h2>
            {event.venue ? <p className={styles.strong}>{event.venue}</p> : null}
            {event.venueAddress ? <p>{event.venueAddress}</p> : null}
            {event.neighbourhood ? <p className={styles.muted}>{event.neighbourhood}</p> : null}
            <div className={styles.links}>
              {maps ? (
                <a href={maps} target="_blank" rel="noopener noreferrer" className={styles.secondary}>
                  <DetailIcon name="pin" />
                  Open in Maps
                  <span className="visually-hidden"> (opens in a new tab)</span>
                </a>
              ) : null}
              {event.venueWebsite ? (
                <a href={event.venueWebsite} target="_blank" rel="noopener noreferrer" className={styles.textLink}>
                  Venue website
                  <span className="visually-hidden"> (opens in a new tab)</span>
                </a>
              ) : null}
            </div>
          </section>
        ) : null}

        <section className={styles.section} aria-labelledby="price-h">
          <h2 id="price-h" className={styles.sectionLabel}>
            Price
          </h2>
          <p data-testid="detail-price">
            <ConfidenceText state={price.confidence}>{price.text}</ConfidenceText>
          </p>
        </section>

        <AboutSection description={event.description} summary={event.summary} summaryProvenance={event.summaryProvenance} />

        {hasFacts ? (
          <section className={styles.section} aria-labelledby="facts-h">
            <h2 id="facts-h" className={styles.sectionLabel}>
              Good to know
            </h2>
            <dl className={styles.facts}>
              {event.facts.age ? (
                <div className={styles.fact}>
                  <dt>Age</dt>
                  <dd>{event.facts.age}</dd>
                </div>
              ) : null}
              {booking ? (
                <div className={styles.fact}>
                  <dt>Booking</dt>
                  <dd>{booking}</dd>
                </div>
              ) : null}
              {accessibility.length > 0 ? (
                <div className={styles.fact}>
                  <dt>Accessibility</dt>
                  <dd>{accessibility.join(" · ")}</dd>
                </div>
              ) : null}
              {languages.length > 0 ? (
                <div className={styles.fact}>
                  <dt>{languages.length > 1 ? "Languages" : "Language"}</dt>
                  <dd>{languages.join(", ")}</dd>
                </div>
              ) : null}
            </dl>
          </section>
        ) : null}

        {link ? (
          <div className={styles.cta}>
            <PrimaryAction eventId={event.id} category={event.category} venue={event.venue} href={link.href} label={link.label} />
          </div>
        ) : null}

        {event.sources.length > 0 || event.verifiedAt ? (
          <footer className={styles.sources}>
            {event.sources.length > 0 ? (
              <p>
                From{" "}
                {event.sources.map((s, i) => (
                  <span key={s.key}>
                    {i > 0 ? (i === event.sources.length - 1 ? " and " : ", ") : null}
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className={styles.textLink}>
                        {s.name}
                      </a>
                    ) : (
                      s.name
                    )}
                  </span>
                ))}
                .
              </p>
            ) : null}
            {attributions.map((a) => (
              <p key={a}>{a}</p>
            ))}
            {event.verifiedAt ? <VerifiedLine verifiedAt={event.verifiedAt} renderedAt={renderedAt} /> : null}
          </footer>
        ) : null}
      </div>
    </main>
  );
}
