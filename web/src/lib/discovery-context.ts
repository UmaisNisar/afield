/**
 * DiscoveryContext: the date horizon plus quick filters, kept in the URL (UX_DESIGN §2,
 * "State preservation"). Feed and map both read it, and tab switches carry it along.
 *
 * Unknown values are rejected: an unknown horizon falls back to the default, unknown filters
 * are dropped. Serialising is canonical (fixed filter order, defaults omitted), so equal
 * contexts always produce equal URLs.
 */

export const HORIZONS = ["today", "week", "month"] as const;
export type Horizon = (typeof HORIZONS)[number];
export const DEFAULT_HORIZON: Horizon = "today";

/** Toggleable quick filters. "More" is not a filter: it opens a sheet. */
export const FILTERS = ["free", "near", "under25"] as const;
export type Filter = (typeof FILTERS)[number];

export interface DiscoveryContext {
  readonly horizon: Horizon;
  readonly filters: readonly Filter[];
}

export const DEFAULT_CONTEXT: DiscoveryContext = { horizon: DEFAULT_HORIZON, filters: [] };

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

export function parseHorizon(value: string | undefined): Horizon {
  return isHorizon(value) ? value : DEFAULT_HORIZON;
}

/** Comma list to known filters, deduplicated, in canonical order. Unknown entries are dropped. */
export function parseFilters(value: string | undefined): Filter[] {
  if (!value) return [];
  const wanted = new Set(value.split(",").map((part) => part.trim()));
  return FILTERS.filter((f) => wanted.has(f));
}

export function parseDiscoveryContext(input: ParamsInput): DiscoveryContext {
  return {
    horizon: parseHorizon(firstValue(input, "h")),
    filters: parseFilters(firstValue(input, "f")),
  };
}

/** Canonical query string without the leading "?" ("" for the default context). */
export function serialiseDiscoveryContext(context: DiscoveryContext): string {
  const params = new URLSearchParams();
  if (context.horizon !== DEFAULT_HORIZON) params.set("h", context.horizon);
  const filters = FILTERS.filter((f) => context.filters.includes(f));
  if (filters.length > 0) params.set("f", filters.join(","));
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
