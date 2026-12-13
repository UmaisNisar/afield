import type { SurpriseKind } from "@/lib/ranking/surprise";

/*
 * What the Surprise slots say (UX_DESIGN §3.5). Without an origin the first slot's rule is "within
 * 3 km of Union Station", not near the person, so it is labelled "Downtown", never "Close by".
 */

export function slotLabel(kind: SurpriseKind, hasOrigin: boolean): string {
  if (kind === "close-by") return hasOrigin ? "Close by" : "Downtown";
  return kind === "different" ? "Something different" : "Worth the trip";
}

export interface EmptyContext {
  hasOrigin: boolean;
  /** After 22:00 only nightlife qualifies. */
  night: boolean;
  /** Something qualifies, but it has already been shown this session. */
  seen: boolean;
}

/** The quiet line of an empty slot: why it is empty, truthfully. */
export function emptyText(kind: SurpriseKind, { hasOrigin, night, seen }: EmptyContext): string {
  const where = hasOrigin ? "close by" : "downtown";
  if (seen) {
    if (kind === "close-by") return `No new pick ${where} this session`;
    return kind === "different" ? "No new different pick this session" : "No new standout pick this session";
  }
  if (night) {
    if (kind === "close-by") return `No nightlife ${where} at this hour`;
    return kind === "different" ? "No other nightlife to suggest at this hour" : "No standout nightlife tonight or tomorrow";
  }
  if (kind === "close-by") return `Nothing ${where} in the next few hours`;
  return kind === "different" ? "Nothing different to suggest right now" : "Nothing standout today or tomorrow";
}
