/**
 * Map-only URL parameters, on top of the shared DiscoveryContext (h, f, c, n, q):
 *
 *   e      focus one event: select it, centre on it, sheet at the Card detent ("Show on map" on detail)
 *   saved  "1": show upcoming saved events instead of the horizon's candidates ("Show on map" on Saved)
 *
 * They are read by the Map screen only and dropped when leaving it (the capsule links carry just
 * the DiscoveryContext). Camera, selection and sheet detent are session state, not URL state.
 */
import { withContext, type DiscoveryContext, type ParamsInput } from "@/lib/discovery-context";

export interface MapParams {
  readonly eventId: string | null;
  readonly saved: boolean;
}

/** Event ids are UUIDs (as validated by /e/[id]); anything else is ignored. */
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(input: ParamsInput, key: string): string | undefined {
  if (input instanceof URLSearchParams) return input.get(key) ?? undefined;
  const raw = input[key];
  return Array.isArray(raw) ? raw[0] : raw;
}

export function parseMapParams(input: ParamsInput): MapParams {
  const e = first(input, "e");
  return { eventId: e && EVENT_ID.test(e) ? e : null, saved: first(input, "saved") === "1" };
}

/** "/map?<context>[&e=…][&saved=1]" */
export function mapHref(context: DiscoveryContext, params: Partial<MapParams> = {}): string {
  const base = withContext("/map", context);
  const extra = new URLSearchParams();
  if (params.eventId && EVENT_ID.test(params.eventId)) extra.set("e", params.eventId);
  if (params.saved) extra.set("saved", "1");
  const tail = extra.toString();
  if (!tail) return base;
  return base.includes("?") ? `${base}&${tail}` : `${base}?${tail}`;
}
