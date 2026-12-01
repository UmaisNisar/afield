import { CATEGORIES } from "@/lib/contracts";
import type { Category, DisplayImage, EventFacts, EventKind, EventStatus, Price, PriceStatus, Slot } from "@/lib/contracts";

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
const SETTINGS = new Set(["indoor", "outdoor", "mixed"]);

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
  if (typeof setting === "string" && SETTINGS.has(setting)) facts.setting = setting as EventFacts["setting"];
  return facts;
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
