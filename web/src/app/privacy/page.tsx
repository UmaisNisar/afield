import type { Metadata } from "next";
import { Credits } from "@/components/privacy/Credits";
import styles from "./privacy.module.css";

export const metadata: Metadata = { title: "Privacy notice" };

/**
 * The plain-language privacy notice (M8 S4, PRIVACY.md is the source of truth: change both
 * together). Static: no data, no client code of its own, precached by the service worker so it
 * opens offline. The controls themselves live in the Privacy sheet (⋯ → Privacy on Discover).
 */
export default function PrivacyPage() {
  return (
    <main className={`column ${styles.screen}`}>
      <h1 className={`hero-title ${styles.title}`}>Privacy notice</h1>
      <p className={styles.updated}>Last updated 13 December 2026</p>

      <div className={styles.body}>
        <p className={styles.lead}>
          Afield has no accounts and keeps nothing about you on its server. What it learns about your taste stays on this
          phone, and the feed is ordered here, on the phone.
        </p>

        <section className={styles.section} aria-labelledby="privacy-device">
          <h2 id="privacy-device" className={styles.heading}>
            What stays on this phone
          </h2>
          <ul className={styles.list}>
            <li>Your saved events, with a copy of each one’s title, venue, time and price so Saved opens offline.</li>
            <li>
              A record of the events you see, open, save, hide, follow to their source or get directions to, with facts
              about the event (its category, price, time of day, neighbourhood and labels). It is kept for 180 days and
              orders your feed. For search and filters it notes only that you used them, never what you typed.
            </li>
            <li>
              Your settings: personalisation on or off, a random number that reshuffles the feed each day, whether
              location is on and the starting point you picked.
            </li>
            <li>Copies of recent listings and pages, so the app opens without a connection.</li>
            <li>For as long as the tab is open: your place on the map and what Surprise has already shown you.</li>
          </ul>
        </section>

        <section className={styles.section} aria-labelledby="privacy-leaves">
          <h2 id="privacy-leaves" className={styles.heading}>
            What leaves this phone
          </h2>
          <ul className={styles.list}>
            <li>
              <strong>Search words.</strong> What you type in search is sent to our server to find matching events, and is
              kept in the page address. No account or device id goes with it.
            </li>
            <li>
              <strong>Saved event ids.</strong> To check your saved events for changes, only their ids are sent.
            </li>
            <li>
              <strong>Map tiles.</strong> The map is drawn from OpenFreeMap, so their server sees your IP address and
              which part of the map you are looking at.
            </li>
            <li>
              <strong>Event images.</strong> Pictures come straight from where each listing gets them (for example
              Ticketmaster), so those servers see your IP address and which pictures are loaded.
            </li>
            <li>
              <strong>Request logs.</strong> Our host keeps standard logs of each request: the page address (including
              search words and filters), the response and its timing.
            </li>
          </ul>
          <p className={styles.text}>
            That is all. Afield has no analytics, ads, trackers or fingerprinting, serves its own fonts, and never sells or
            shares data. What you like is never sent anywhere, including to an AI service.
          </p>
        </section>

        <section className={styles.section} aria-labelledby="privacy-location">
          <h2 id="privacy-location" className={styles.heading}>
            Location
          </h2>
          <p className={styles.text}>
            Afield asks for your location only when you tap “Use my location”, takes one reading and doesn’t follow you.
            Once you have turned it on, Afield takes one reading each time you open it, while your browser still allows
            it, until you turn location off.
            The reading is rounded to about 100 m, kept in memory only and never sent: walk times are worked out on this
            phone, and directions links carry only where you are going. Afield never keeps a history of where you have
            been.
          </p>
        </section>

        <section className={styles.section} aria-labelledby="privacy-controls">
          <h2 id="privacy-controls" className={styles.heading}>
            Your controls
          </h2>
          <p className={styles.text}>On Discover, tap ⋯ (Settings and more), then Privacy.</p>
          <ul className={styles.list}>
            <li>
              <strong>Personalise my feed.</strong> Turn it off and the feed is the same for everyone, and nothing new is
              recorded except events you hide. What is already kept stays until you reset it.
            </li>
            <li>
              <strong>Reset personalisation.</strong> Clears the record on this phone and everything learned from it. Your
              saves stay.
            </li>
            <li>
              <strong>Delete everything.</strong> Removes your saves, the record, your settings and the offline copies
              from this phone.
            </li>
            <li>
              <strong>Turn off location.</strong> Afield stops using your location. To take back the permission itself on
              iPhone: Settings → Privacy &amp; Security → Location Services → Safari Websites.
            </li>
          </ul>
        </section>

        <section className={styles.section} aria-labelledby="privacy-never">
          <h2 id="privacy-never" className={styles.heading}>
            What Afield never does
          </h2>
          <p className={styles.text}>
            It never guesses or stores sensitive things about you, such as health, religion, ethnicity, sexuality,
            politics or money. A cultural or faith event counts towards a kind of event, never towards a trait of yours.
          </p>
          <p className={styles.text}>
            If Afield ever adds accounts, syncing, analytics or AI that reads what you type, this notice changes first.
            This notice is not legal advice and will be reviewed before any public launch.
          </p>
        </section>

        <section className={styles.section} aria-labelledby="privacy-credits">
          <h2 id="privacy-credits" className={styles.heading}>
            Sources and credits
          </h2>
          <Credits />
        </section>
      </div>
    </main>
  );
}
