/**
 * DiscoveryContext: the date horizon, filters and search query, kept in the URL (UX_DESIGN §2,
 * "State preservation"). Feed and map both read it, and tab switches carry it along.
 *
 *   h  horizon        today (default) | week | month
 *   f  quick filters  free, under25 (comma list). "near" was an M1 filter: M3 has no location
 *                     (plan D7), so old URLs carrying it still parse and the value is dropped.
 *   c  categories     comma list of contract categories
 *   n  neighbourhood  one neighbourhood name, matched exactly against Candidate.neighbourhood
 *   q  search query   free text
 *
 * Unknown values are rejected: an unknown horizon falls back to the default, unknown filters and
 * categories are dropped, a neighbourhood with characters no Toronto name uses is ignored.
 * Serialising is canonical (fixed order, defaults omitted), so equal contexts produce equal URLs.
 */
import { CATEGORIES, HORIZONS, type Category, type Horizon } from "@/lib/contracts";
import type { FeedFilters } from "@/lib/ranking/types";

export { HORIZONS, type Horizon };
export const DEFAULT_HORIZON: Horizon = "today";

/** Toggleable quick filters. Category and neighbourhood are pickers, not toggles. */
export const FILTERS = ["free", "under25"] as const;
export type Filter = (typeof FILTERS)[number];

export const MAX_NEIGHBOURHOOD_LENGTH = 80;
export const MAX_QUERY_LENGTH = 100;

export interface DiscoveryContext {
  readonly horizon: Horizon;
  readonly filters: readonly Filter[];
  readonly categories: readonly Category[];
  readonly neighbourhood: string | null;
  /** Trimmed; "" when not searching. */
  readonly query: string;
}

export const DEFAULT_CONTEXT: DiscoveryContext = {
  horizon: DEFAULT_HORIZON,
  filters: [],
  categories: [],
  neighbourhood: null,
  query: "",
};

/** Anything URLSearchParams-like, or Next's `searchParams` record. */
export type ParamsInput = URLSearchParams | Readonly<Record<string, string | string[] | undefined>>;

function firstValue(input: ParamsInput, key: string): string | undefined {
  if (input instanceof URLSearchParams) return input.get(key) ?? undefined;
  const raw = input[key];
  return Array.isArray(raw) ? raw[0] : raw;
}

export function isHorizon(value: unknown): value is Horizon {
  return typeof value === "string" && (HORIZONS as readonly string[]).includes(value);
}

export function isFilter(value: unknown): value is Filter {
  return typeof value === "string" && (FILTERS as readonly string[]).includes(value);
}

export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && (CATEGORIES as readonly string[]).includes(value);
}

export function parseHorizon(value: string | undefined): Horizon {
  return isHorizon(value) ? value : DEFAULT_HORIZON;
}

function commaSet(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(",").map((part) => part.trim()));
}

/** Comma list to known filters, deduplicated, in canonical order. Unknown entries (and "near") are dropped. */
export function parseFilters(value: string | undefined): Filter[] {
  const wanted = commaSet(value);
  return FILTERS.filter((f) => wanted.has(f));
}

export function parseCategories(value: string | undefined): Category[] {
  const wanted = commaSet(value);
  return CATEGORIES.filter((c) => wanted.has(c));
}

// Letters (any script), digits, spaces and the punctuation Toronto's 158 names use:
// "Yonge-St.Clair", "L'Amoreaux", "Mimico (includes Humber Bay Shores)".
const NEIGHBOURHOOD_PATTERN = /^[\p{L}\p{N} .,'’&()/-]+$/u;

export function parseNeighbourhood(value: string | undefined): string | null {
  const name = value?.trim().replace(/\s+/g, " ") ?? "";
  if (!name || name.length > MAX_NEIGHBOURHOOD_LENGTH || !NEIGHBOURHOOD_PATTERN.test(name)) return null;
  return name;
}

// Control characters never belong in a query.
const CONTROL = /[\u0000-\u001f\u007f]/g;

export function parseQuery(value: string | undefined): string {
  return (value ?? "").replace(CONTROL, " ").trim().slice(0, MAX_QUERY_LENGTH).trim();
}

export function parseDiscoveryContext(input: ParamsInput): DiscoveryContext {
  return {
    horizon: parseHorizon(firstValue(input, "h")),
    filters: parseFilters(firstValue(input, "f")),
    categories: parseCategories(firstValue(input, "c")),
    neighbourhood: parseNeighbourhood(firstValue(input, "n")),
    query: parseQuery(firstValue(input, "q")),
  };
}

/** Canonical query string without the leading "?" ("" for the default context). */
export function serialiseDiscoveryContext(context: DiscoveryContext): string {
  const params = new URLSearchParams();
  if (context.horizon !== DEFAULT_HORIZON) params.set("h", context.horizon);
  const filters = FILTERS.filter((f) => context.filters.includes(f));
  if (filters.length > 0) params.set("f", filters.join(","));
  const categories = CATEGORIES.filter((c) => context.categories.includes(c));
  if (categories.length > 0) params.set("c", categories.join(","));
  const neighbourhood = parseNeighbourhood(context.neighbourhood ?? undefined);
  if (neighbourhood) params.set("n", neighbourhood);
  const query = parseQuery(context.query);
  if (query) params.set("q", query);
  // Keep commas readable in the address bar; they are valid in a query string.
  return params.toString().replace(/%2C/g, ",");
}

/** A path with the context appended, e.g. withContext("/map", ctx) → "/map?h=week". */
export function withContext(pathname: string, context: DiscoveryContext): string {
  const query = serialiseDiscoveryContext(context);
  return query ? `${pathname}?${query}` : pathname;
}

export function toggleFilter(context: DiscoveryContext, filter: Filter): DiscoveryContext {
  const on = context.filters.includes(filter);
  const next = on ? context.filters.filter((f) => f !== filter) : [...context.filters, filter];
  return { ...context, filters: FILTERS.filter((f) => next.includes(f)) };
}

export function withCategories(context: DiscoveryContext, categories: readonly Category[]): DiscoveryContext {
  return { ...context, categories: CATEGORIES.filter((c) => categories.includes(c)) };
}

export function withNeighbourhood(context: DiscoveryContext, neighbourhood: string | null): DiscoveryContext {
  return { ...context, neighbourhood: parseNeighbourhood(neighbourhood ?? undefined) };
}

export function withQuery(context: DiscoveryContext, query: string): DiscoveryContext {
  return { ...context, query: parseQuery(query) };
}

/** True when any filter narrows the feed (the query is not a filter). */
export function hasFilters(context: DiscoveryContext): boolean {
  return context.filters.length > 0 || context.categories.length > 0 || context.neighbourhood !== null;
}

export function clearFilters(context: DiscoveryContext): DiscoveryContext {
  return { ...context, filters: [], categories: [], neighbourhood: null };
}

/** The ranking library's filter shape. */
export function toFeedFilters(context: DiscoveryContext): FeedFilters {
  return {
    free: context.filters.includes("free"),
    under25: context.filters.includes("under25"),
    categories: [...context.categories],
    neighbourhood: context.neighbourhood,
  };
}
