/**
 * DiscoveryContext: the date horizon, filters and search query, kept in the URL (UX_DESIGN §2,
 * "State preservation"). Feed and map both read it, and tab switches carry it along.
 *
 *   h  horizon        today (default) | week | month
 *   f  quick filters  free, under25, walk (comma list). "walk" = within the walk threshold of the
 *                     origin ("Near me"); it narrows only when there is an origin. "near" was an
 *                     M1 filter: old URLs carrying it still parse and the value is dropped.
 *   w  walk minutes   10 | 20 | 30, the "walk" threshold (default 20; written only when it is not
 *                     the default and the walk filter is on)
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
export const FILTERS = ["free", "under25", "walk"] as const;
export type Filter = (typeof FILTERS)[number];

/** The walk filter's thresholds in estimated minutes (MAP_AND_LOCATION §3). */
export const WALK_THRESHOLDS = [10, 20, 30] as const;
export type WalkThreshold = (typeof WALK_THRESHOLDS)[number];
export const DEFAULT_WALK: WalkThreshold = 20;

export const MAX_NEIGHBOURHOOD_LENGTH = 80;
export const MAX_QUERY_LENGTH = 100;

export interface DiscoveryContext {
  readonly horizon: Horizon;
  readonly filters: readonly Filter[];
  readonly categories: readonly Category[];
  readonly neighbourhood: string | null;
  /** Max minutes for the "walk" filter. Only meaningful (and serialised) while that filter is on; the default otherwise. */
  readonly walkThreshold: WalkThreshold;
  /** Trimmed; "" when not searching. */
  readonly query: string;
}

export const DEFAULT_CONTEXT: DiscoveryContext = {
  horizon: DEFAULT_HORIZON,
  filters: [],
  categories: [],
  neighbourhood: null,
  walkThreshold: DEFAULT_WALK,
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

/** "10" | "20" | "30"; anything else is the default. */
export function parseWalkThreshold(value: string | undefined): WalkThreshold {
  const n = Number(value);
  return (WALK_THRESHOLDS as readonly number[]).includes(n) && value === String(n) ? (n as WalkThreshold) : DEFAULT_WALK;
}

// Control characters never belong in a query.
const CONTROL = /[\u0000-\u001f\u007f]/g;

export function parseQuery(value: string | undefined): string {
  return (value ?? "").replace(CONTROL, " ").trim().slice(0, MAX_QUERY_LENGTH).trim();
}

export function parseDiscoveryContext(input: ParamsInput): DiscoveryContext {
  const filters = parseFilters(firstValue(input, "f"));
  return {
    horizon: parseHorizon(firstValue(input, "h")),
    filters,
    categories: parseCategories(firstValue(input, "c")),
    neighbourhood: parseNeighbourhood(firstValue(input, "n")),
    // A threshold without the walk filter is meaningless (and never written), so it reads as the default.
    walkThreshold: filters.includes("walk") ? parseWalkThreshold(firstValue(input, "w")) : DEFAULT_WALK,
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
  // The threshold only means something while the walk filter is on.
  const walk = parseWalkThreshold(String(context.walkThreshold));
  if (filters.includes("walk") && walk !== DEFAULT_WALK) params.set("w", String(walk));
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
  const walkThreshold = filter === "walk" && on ? DEFAULT_WALK : context.walkThreshold;
  return { ...context, filters: FILTERS.filter((f) => next.includes(f)), walkThreshold };
}

export function withCategories(context: DiscoveryContext, categories: readonly Category[]): DiscoveryContext {
  return { ...context, categories: CATEGORIES.filter((c) => categories.includes(c)) };
}

export function withNeighbourhood(context: DiscoveryContext, neighbourhood: string | null): DiscoveryContext {
  return { ...context, neighbourhood: parseNeighbourhood(neighbourhood ?? undefined) };
}

export function withWalkThreshold(context: DiscoveryContext, walkThreshold: WalkThreshold): DiscoveryContext {
  return { ...context, walkThreshold: parseWalkThreshold(String(walkThreshold)) };
}

/** The filter sheet's walk control: off, or on at a threshold. */
export function withWalk(context: DiscoveryContext, minutes: WalkThreshold | null): DiscoveryContext {
  const others: readonly Filter[] = context.filters.filter((f) => f !== "walk");
  if (minutes === null) return { ...context, filters: others, walkThreshold: DEFAULT_WALK };
  return { ...context, filters: FILTERS.filter((f) => f === "walk" || others.includes(f)), walkThreshold: parseWalkThreshold(String(minutes)) };
}

/** Price is one choice in the UI. The URL may carry both (old links); Free is the stricter, so it wins. */
export const PRICE_CHOICES = ["any", "free", "under25"] as const;
export type PriceChoice = (typeof PRICE_CHOICES)[number];

export function priceChoice(context: DiscoveryContext): PriceChoice {
  if (context.filters.includes("free")) return "free";
  return context.filters.includes("under25") ? "under25" : "any";
}

export function withPrice(context: DiscoveryContext, price: PriceChoice): DiscoveryContext {
  const others: readonly Filter[] = context.filters.filter((f) => f !== "free" && f !== "under25");
  return { ...context, filters: FILTERS.filter((f) => f === price || others.includes(f)) };
}

/**
 * How many of the filter sheet's groups narrow the feed (walk, price, categories, neighbourhood),
 * for the More chip's badge. Walk counts only with an origin, as in hasFilters.
 */
export function sheetFilterCount(context: DiscoveryContext, walkApplies = true): number {
  return (
    Number(walkApplies && context.filters.includes("walk")) +
    Number(priceChoice(context) !== "any") +
    Number(context.categories.length > 0) +
    Number(context.neighbourhood !== null)
  );
}

export function withQuery(context: DiscoveryContext, query: string): DiscoveryContext {
  return { ...context, query: parseQuery(query) };
}

/**
 * True when any filter narrows the feed (the query is not a filter). The walk filter narrows only
 * when there is an origin to measure from: pass `walkApplies: false` without one, so an inert
 * "f=walk" doesn't produce "Nothing with these filters" next to an unpressed chip.
 */
export function hasFilters(context: DiscoveryContext, walkApplies = true): boolean {
  const active = walkApplies ? context.filters : context.filters.filter((f) => f !== "walk");
  return active.length > 0 || context.categories.length > 0 || context.neighbourhood !== null;
}

export function clearFilters(context: DiscoveryContext): DiscoveryContext {
  return { ...context, filters: [], categories: [], neighbourhood: null, walkThreshold: DEFAULT_WALK };
}

/** The ranking library's filter shape. */
export function toFeedFilters(context: DiscoveryContext): FeedFilters {
  return {
    free: context.filters.includes("free"),
    under25: context.filters.includes("under25"),
    categories: [...context.categories],
    neighbourhood: context.neighbourhood,
    walk: context.filters.includes("walk") ? context.walkThreshold : null,
  };
}
