import { ConfidenceText } from "@/components/ConfidenceText";
import type { ParkingLot, TransitStop } from "@/lib/contracts";
import { NO_PARKING, NO_TRANSIT, lotFacts, lotLabel, peakLine, rateLine, stopLabel, venueWalk } from "./travel";
import styles from "./Detail.module.css";

/*
 * Transit and parking under "Getting there" (UX_DESIGN §3.2 item 5, plan D3/D4). Everything here
 * comes from the server-rendered detail (public data, venue → stop/lot), so it is in the first
 * HTML and never moves. Each estimate sits on its own one-line row, so the "est." tag moving to
 * the person's walk line (when that appears) can't change a row's height. Live free spaces don't
 * exist in public data and are never shown.
 *
 * null (not known: reference not loaded, or a read model without M5) hides that group entirely.
 * Only a loaded, empty list may say "none within …": an unknown must never read as "nothing nearby".
 */

export interface TravelRowsProps {
  transit: TransitStop[] | null;
  parking: ParkingLot[] | null;
  /** The person's own walk estimate is on screen above: it carries the "est." tag instead. */
  estimateTagUsed: boolean;
}

export function TravelRows({ transit, parking, estimateTagUsed }: TravelRowsProps) {
  // "est." goes on the first estimate on the screen only (DESIGN_SYSTEM §8): here, the first
  // stop's walk, else the first lot's walk (each lot's walk comes before its rate).
  const hasStops = !!transit && transit.length > 0;
  const tagStop = !estimateTagUsed && hasStops;
  const tagLot = !estimateTagUsed && !hasStops;
  if (!transit && !parking) return null;
  const period = parking?.find((l) => l.period)?.period ?? "quarterly";

  return (
    <>
      {transit ? (
        <div className={styles.travelGroup} data-testid="travel-transit">
          <h3 className={styles.travelLabel}>Transit</h3>
          {transit.length > 0 ? (
            <ul className={styles.travelList}>
              {transit.map((stop, i) => (
                <li key={`${stop.mode}-${stop.name}`} className={styles.travelRow} data-testid="transit-row" data-mode={stop.mode}>
                  <p className={styles.travelName}>
                    <ConfidenceText state="verified">{stopLabel(stop)}</ConfidenceText>
                  </p>
                  <p className={styles.travelLine}>
                    <ConfidenceText state="estimated" firstUse={tagStop && i === 0}>
                      {venueWalk(stop.metres)}
                    </ConfidenceText>
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.travelNone} data-testid="transit-none">
              <ConfidenceText state="unknown">{NO_TRANSIT}</ConfidenceText>
            </p>
          )}
        </div>
      ) : null}

      {parking ? (
        <div className={styles.travelGroup} data-testid="travel-parking">
          <h3 className={styles.travelLabel}>Parking</h3>
          {parking.length > 0 ? (
            <ul className={styles.travelList}>
              {parking.map((lot, i) => {
                const peak = peakLine(lot);
                const rate = rateLine(lot);
                return (
                  <li key={lot.number ?? lot.name} className={styles.travelRow} data-testid="parking-row">
                    <p className={styles.travelName}>
                      <ConfidenceText state="verified">{lotLabel(lot)}</ConfidenceText>
                    </p>
                    <p className={styles.travelMeta}>
                      <ConfidenceText state="verified">{lotFacts(lot)}</ConfidenceText>
                    </p>
                    <p className={styles.travelLine}>
                      <ConfidenceText state="estimated" firstUse={tagLot && i === 0}>
                        {venueWalk(lot.metres)}
                      </ConfidenceText>
                    </p>
                    {peak ? (
                      <p className={styles.travelMeta}>
                        <ConfidenceText state="verified">{peak}</ConfidenceText>
                      </p>
                    ) : null}
                    {rate ? (
                      <p className={styles.travelMeta}>
                        <ConfidenceText state="estimated">
                          {rate}
                        </ConfidenceText>
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={styles.travelNone} data-testid="parking-none">
              <ConfidenceText state="unknown">{NO_PARKING}</ConfidenceText>
            </p>
          )}
        </div>
      ) : null}

      <p className={styles.travelCredit} data-prose="" data-testid="travel-credit">
        {[
          transit ? "Transit: TTC GTFS" : null,
          parking ? `Parking: Toronto Parking Authority (2019 locations and rates, ${period} occupancy)` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        . Open Government Licence – Toronto.
      </p>
    </>
  );
}
