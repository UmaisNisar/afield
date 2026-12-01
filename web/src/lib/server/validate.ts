import { HORIZONS, type Horizon } from "@/lib/contracts";

/**
 * Hand-written validators for the four route inputs (plan D8: no zod). Each returns the clean
 * value or null; routes answer 400 on null. Pure, so they're unit-tested without a server.
 */

export function parseHorizon(value: string | null): Horizon | null {
  return value !== null && (HORIZONS as readonly string[]).includes(value) ? (value as Horizon) : null;
}

/**
 * Search length limits in characters (Unicode code points, not UTF-16 units). Shared with the
 * device (lib/client/search.ts clips to the max), so this module must stay free of server-only imports.
 */
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_MAX_CHARS = 80;

/** Length in code points: "😀" is one character, as the user sees it. */
export function charCount(text: string): number {
  return [...text].length;
}

/** Trim and collapse whitespace; 2–80 characters, no control characters. */
export function parseSearchQuery(value: string | null): string | null {
  if (value === null) return null;
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) return null;
  const q = value.replace(/\s+/g, " ").trim();
  const length = charCount(q);
  return length >= SEARCH_MIN_CHARS && length <= SEARCH_MAX_CHARS ? q : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A canonical lower-case UUID, or null. */
export function parseUuid(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

export const IDS_MAX = 200;
export const IDS_BODY_MAX_BYTES = 16 * 1024;

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** POST /api/events/by-ids body: `{"ids": [...]}` with 1–200 UUIDs. Duplicates collapse. */
export function parseIdsBody(raw: string): string[] | null {
  if (utf8Length(raw) > IDS_BODY_MAX_BYTES) return null;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const ids = (body as { ids?: unknown }).ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > IDS_MAX) return null;
  const clean = new Set<string>();
  for (const id of ids) {
    const uuid = parseUuid(id);
    if (!uuid) return null;
    clean.add(uuid);
  }
  return [...clean];
}

/**
 * As-you-type tsquery: every word must match, the last one as a prefix. Tokens are reduced to
 * letters and digits, so no tsquery operator can come from the user; null when nothing is left.
 * The result is still passed as a query parameter, never spliced into SQL.
 */
export function prefixTsQuery(q: string): string | null {
  const tokens = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
  if (tokens.length === 0) return null;
  const last = tokens.pop()!;
  return [...tokens, `${last}:*`].join(" & ");
}
