import styles from "./PrivacySheet.module.css";

const LICENCE_URL = "https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/";
const OGL_TORONTO = "Contains information licensed under the Open Government Licence – Toronto.";

/**
 * "Sources and credits": one list for the Privacy sheet and the /privacy notice. A server-safe
 * component (no hooks), so the static notice page renders it without client JS. The caller supplies
 * the heading, at the level its own outline needs.
 */
export function Credits() {
  return (
    <>
      <ul className={styles.list} data-testid="credits">
        <li>Events from the City of Toronto’s Festivals &amp; Events open data. {OGL_TORONTO}</li>
        <li>Programs from Toronto Public Library’s events open data, published by the City of Toronto. {OGL_TORONTO}</li>
        <li>Neighbourhood boundaries and library branch locations from City of Toronto open data. {OGL_TORONTO}</li>
        <li>
          Transit stops and routes from the TTC’s GTFS schedule data, and Green P lots, rates and occupancy from the Toronto
          Parking Authority, both published by the City of Toronto. {OGL_TORONTO}
        </li>
        <li>
          Weather from Environment and Climate Change Canada’s City Page Weather. Data Source: Environment and Climate
          Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate
          Change Canada.
        </li>
        <li>Concerts, sports and theatre from the Ticketmaster Discovery API, when its events are shown.</li>
        <li>
          Some event labels (topics, indoors or outdoors) and, where switched on, one-line summaries are written by Google
          Gemini when listings are collected, from the public listing only. Nothing about you is sent. AI summaries say so
          on the event’s page.
        </li>
        <li>
          Map tiles from OpenFreeMap. Map design © OpenMapTiles (CC BY 4.0). Map data © OpenStreetMap contributors (ODbL).
          Map rendering: MapLibre GL JS (BSD-3-Clause).
        </li>
        <li>Fonts: Fraunces and Instrument Sans (SIL Open Font License). Icons: Lucide (ISC licence).</li>
      </ul>
      <p className={styles.text}>
        <a href={LICENCE_URL} target="_blank" rel="noopener noreferrer" className={styles.link}>
          Open Government Licence – Toronto
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      </p>
      <p className={styles.text}>Each event page names its source and when it was last checked.</p>
    </>
  );
}
