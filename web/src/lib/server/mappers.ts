import { CATEGORIES, SETTINGS, SOCIAL_MODES, TOPICS } from "@/lib/contracts";
import type {
  CandidateFeatures,
  Category,
  DisplayImage,
  EventFacts,
  EventKind,
  EventStatus,
  ParkingKind,
  ParkingLot,
  Price,
  PriceStatus,
  Slot,
  TransitMode,
  TransitStop,
} from "@/lib/contracts";

/**
 * Pure row → contract mappers shared by the read-path modules. The database is the trust
 * boundary here too: every value is checked before it reaches the client, and anything that
 * doesn't fit the contract is dropped rather than guessed.
 */

/** Code-unit string order, independent of locale (ISO times and UUIDs sort correctly). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** pg returns timestamptz as Date; JSON inside views carries ISO strings. Both become ISO UTC. */
export function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string" && value.length > 0) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

/** numeric comes back as a string. */
export function numberOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Only absolute https URLs leave the server (TECHNICAL_ARCHITECTURE §6). */
export function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "" ? url.href : null;
  } catch {
    return null;
  }
}

export function toSlot(start: unknown, end: unknown, allDay: unknown): Slot | null {
  const s = isoOrNull(start);
  if (!s) return null;
  return { start: s, end: isoOrNull(end), allDay: allDay === true };
}

const PRICE_STATUSES: readonly PriceStatus[] = ["free", "paid", "pwyc", "unknown"];

/** `unknown` stays unknown: it is never read as free. Currency only accompanies amounts. */
export function toPrice(status: unknown, min: unknown, max: unknown, currency: unknown): Price {
  const s = PRICE_STATUSES.includes(status as PriceStatus) ? (status as PriceStatus) : "unknown";
  const lo = numberOrNull(min);
  const hi = numberOrNull(max);
  const cur = typeof currency === "string" && /^[A-Z]{3}$/.test(currency.trim()) ? currency.trim() : null;
  return { status: s, min: lo, max: hi, currency: lo === null && hi === null ? null : cur };
}

export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && (CATEGORIES as readonly string[]).includes(value);
}

const KINDS: readonly EventKind[] = ["single", "run", "series"];
export function toKind(value: unknown): EventKind {
  return KINDS.includes(value as EventKind) ? (value as EventKind) : "single";
}

const STATUSES: readonly EventStatus[] = ["scheduled", "cancelled", "postponed", "sold_out", "moved_online", "unlisted"];
export function isEventStatus(value: unknown): value is EventStatus {
  return STATUSES.includes(value as EventStatus);
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

/** Provenances the UI may show as fact (EVENT_DATA_MODEL §2). rule:* and ai:* never pass. */
const FACT_PROVENANCES = new Set(["source", "venue"]);
const oneOf = <T extends string>(values: readonly T[], v: unknown): v is T => typeof v === "string" && (values as readonly string[]).includes(v);

/**
 * attributes jsonb `{"name": {"v": ..., "p": provenance}}` → EventFacts. Only source/venue
 * provenance, only the known keys, only values of the expected shape.
 */
export function toFacts(attributes: unknown): EventFacts {
  const facts: EventFacts = {};
  if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) return facts;
  const fact = (key: string): unknown => {
    const entry = (attributes as Record<string, unknown>)[key];
    if (!entry || typeof entry !== "object") return undefined;
    const { v, p } = entry as { v?: unknown; p?: unknown };
    return typeof p === "string" && FACT_PROVENANCES.has(p) ? v : undefined;
  };

  const age = fact("age");
  if (typeof age === "string" && age.trim()) facts.age = age.trim();
  const accessibility = stringArray(fact("accessibility"));
  if (accessibility.length) facts.accessibility = accessibility;
  const booking = fact("booking");
  if (typeof booking === "string" && booking.trim()) facts.booking = booking.trim();
  const languages = stringArray(fact("language"));
  if (languages.length) facts.languages = languages;
  const setting = fact("setting");
  if (oneOf(SETTINGS, setting)) facts.setting = setting;
  // Boolean true with provenance "source" only (the City's own flag; the explanation names the City):
  // "true", 1, false, venue/rule/ai provenance leave it absent (the contract never carries false).
  const featured = (attributes as Record<string, unknown>).featured;
  if (featured && typeof featured === "object" && (featured as { v?: unknown }).v === true && (featured as { p?: unknown }).p === "source") {
    facts.featured = true;
  }
  return facts;
}

/** M7: a provenance ranking may use: source, venue, or a named rule:/ai: label ("ai:<model>@<yyyy-mm>"). */
const FEATURE_PROVENANCE = /^(source|venue|(rule|ai):[A-Za-z0-9._@-]{1,80})$/;
const MAX_TOPICS = 3;

/**
 * M7: attributes → the ranking-only CandidateFeatures (setting, social, topics). Any known provenance,
 * so AI labels count; ingestion never lets an AI value replace a source/venue one (AttributeMerge),
 * so a source/venue setting is what arrives when one exists. Strict: an unknown provenance, a value
 * outside the enums or the topic vocabulary, or 0 / more than 3 topics drops that key. undefined
 * when nothing is left, so the payload carries no empty object.
 */
export function toFeatures(attributes: unknown): CandidateFeatures | undefined {
  if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) return undefined;
  const value = (key: string): unknown => {
    const entry = (attributes as Record<string, unknown>)[key];
    if (!entry || typeof entry !== "object") return undefined;
    const { v, p } = entry as { v?: unknown; p?: unknown };
    return typeof p === "string" && FEATURE_PROVENANCE.test(p) ? v : undefined;
  };
  const out: CandidateFeatures = {};
  const setting = value("setting");
  if (oneOf(SETTINGS, setting)) out.setting = setting;
  const social = value("social");
  if (oneOf(SOCIAL_MODES, social)) out.social = social;
  const topics = value("topics");
  if (Array.isArray(topics) && topics.length >= 1 && topics.length <= MAX_TOPICS && topics.every((t) => oneOf(TOPICS, t))) {
    const unique = [...new Set(topics)];
    if (unique.length === topics.length) out.topics = unique;
  }
  return out.setting || out.social || out.topics ? out : undefined;
}

/**
 * events.image jsonb `{url, width, height, dominant, credit, status}` (the views already null it
 * unless status = ok) → DisplayImage, only for an https URL. Venue images don't exist yet.
 */
export function toImage(image: unknown, alt: string | null): DisplayImage | null {
  if (!image || typeof image !== "object" || Array.isArray(image)) return null;
  const raw = image as Record<string, unknown>;
  if (raw.status !== undefined && raw.status !== "ok") return null;
  const url = httpsUrl(raw.url);
  if (!url) return null;
  const dim = (v: unknown) => {
    const n = numberOrNull(v);
    return n !== null && Number.isInteger(n) && n > 0 ? n : null;
  };
  const color = typeof raw.dominant === "string" && /^#[0-9a-f]{6}$/i.test(raw.dominant) ? raw.dominant.toLowerCase() : null;
  const credit = typeof raw.credit === "string" && raw.credit.trim() ? raw.credit.trim() : null;
  return { kind: "event", url, width: dim(raw.width), height: dim(raw.height), color, alt, credit };
}

/* ---------------------------------------------------------------- M5: travel (v_event_detail) */

const TRANSIT_MODES: readonly TransitMode[] = ["subway", "lrt", "streetcar"];
const PARKING_KINDS: readonly ParkingKind[] = ["garage", "surface"];
export const MAX_TRANSIT = 2;
export const MAX_PARKING = 3;
const MAX_METRES = 5000;

type Raw = Record<string, unknown>;
const asObject = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);

/** A trimmed, non-empty string up to `max` characters, else null. */
function text(value: unknown, max = 120): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

/** An integer in [min, max], else null. Accepts numeric strings (numeric/bigint from pg). */
function intIn(value: unknown, min: number, max: number): number | null {
  const n = numberOrNull(value);
  return n !== null && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** A WGS84 point, or null. */
function point(raw: Raw): { lat: number; lng: number } | null {
  const lat = numberOrNull(raw.lat);
  const lng = numberOrNull(raw.lng);
  return lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/**
 * v_event_detail.transit → at most 2 stops, rapid (subway/LRT) before streetcar, nearest first.
 * Unknown modes (GO, bus, anything new), bad distances or points are dropped, never guessed.
 * null = not known: a missing column (no migration 0006) arrives as undefined, an unloaded
 * reference as SQL NULL, and a list whose every entry failed validation can't prove "none" either.
 * Only a real (validated) list, possibly [], says what is nearby.
 */
export function toTransit(value: unknown): TransitStop[] | null {
  if (!Array.isArray(value)) return null;
  const stops: TransitStop[] = [];
  for (const entry of value) {
    const raw = asObject(entry);
    if (!raw) continue;
    const name = text(raw.name);
    const mode = TRANSIT_MODES.includes(raw.mode as TransitMode) ? (raw.mode as TransitMode) : null;
    const metres = intIn(raw.metres, 0, MAX_METRES);
    const at = point(raw);
    if (!name || !mode || metres === null || !at) continue;
    const routes = stringArray(raw.routes).map((r) => r.trim()).filter((r) => r.length > 0 && r.length <= 80).slice(0, 4);
    stops.push({ name, mode, routes, metres, ...at });
  }
  if (value.length > 0 && stops.length === 0) return null;
  const rank = (s: TransitStop) => (s.mode === "streetcar" ? 1 : 0);
  return stops.sort((a, b) => rank(a) - rank(b) || a.metres - b.metres).slice(0, MAX_TRANSIT);
}

/**
 * v_event_detail.parking → at most 3 Green P lots, nearest first. Unknown kinds (on-street) and
 * bad distances or points drop the lot; an out-of-range capacity or peak % drops only that fact.
 * null = not known, exactly as for toTransit.
 */
export function toParking(value: unknown): ParkingLot[] | null {
  if (!Array.isArray(value)) return null;
  const lots: ParkingLot[] = [];
  for (const entry of value) {
    const raw = asObject(entry);
    if (!raw) continue;
    const name = text(raw.name);
    const kind = PARKING_KINDS.includes(raw.kind as ParkingKind) ? (raw.kind as ParkingKind) : null;
    const metres = intIn(raw.metres, 0, MAX_METRES);
    const at = point(raw);
    if (!name || !kind || metres === null || !at) continue;
    const period = text(raw.period, 20);
    const rateAsOf = text(raw.rate_as_of, 10);
    lots.push({
      name,
      number: text(raw.number, 20),
      kind,
      capacity: intIn(raw.capacity, 0, 100_000),
      peakPct: intIn(raw.peak_pct, 0, 100),
      period: period && /^\d{4} Q[1-4]$/.test(period) ? period : null,
      rate: text(raw.rate, 80),
      rateAsOf: rateAsOf && /^\d{4}$/.test(rateAsOf) ? rateAsOf : null,
      metres,
      ...at,
    });
  }
  if (value.length > 0 && lots.length === 0) return null;
  return lots.sort((a, b) => a.metres - b.metres).slice(0, MAX_PARKING);
}
