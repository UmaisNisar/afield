"use client";

import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/Button";
import { Chip } from "@/components/Chip";
import { CircleButton } from "@/components/CircleButton";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { SearchRow } from "@/components/feed/EventCards";
import { FeedActionsContext, useFeedActionsValue, type CardEvent } from "@/components/feed/FeedActions";
import { FeedBlocks, FeedSkeleton, RowsSkeleton } from "@/components/feed/FeedBlocks";
import { UndoToast } from "@/components/feed/UndoToast";
import { lazySheet } from "@/components/lazySheet";
import type { LocationReason, LocationSheetProps } from "@/components/location/LocationSheet";
import type { PrivacySheetProps } from "@/components/privacy/PrivacySheet";
import { useCandidates } from "@/lib/client/candidates";
import { useImpressions } from "@/lib/client/impressions";
import { SEARCH_MAX_CHARS, useSearch } from "@/lib/client/search";
import type { Candidate, Category, CandidatesResponse, SearchResult } from "@/lib/contracts";
import {
  clearFilters,
  hasFilters,
  parseDiscoveryContext,
  priceChoice,
  serialiseDiscoveryContext,
  sheetFilterCount,
  toFeedFilters,
  toggleFilter,
  withCategories,
  withContext,
  withNeighbourhood,
  withPrice,
  withQuery,
  withWalk,
  type DiscoveryContext,
  type Horizon,
  type WalkThreshold,
} from "@/lib/discovery-context";
import { formatClock, formatSlot } from "@/lib/format/time";
import type { LatLng } from "@/lib/geo/distance";
import { useOrigin, type Origin } from "@/lib/geo/origin";
import {
  composeFeed,
  feedKey,
  isFree,
  isUnder25,
  matchesFilters,
  nextSlot,
  windowEnded,
  withinWalk,
  type Feed,
  type FeedFilters,
  type WeatherHour,
} from "@/lib/ranking";
import { useSaves } from "@/lib/store/saves";
import { usePrivacy, useDeviceSeed } from "@/lib/store/settings";
import { recordSignal, useSignalSummary, useSignalsReady } from "@/lib/store/signals";
import { contextualTitle } from "@/lib/time/toronto";
import type { CardMenuSheetProps, FilterSheetProps, MoreSheetProps, NeighbourhoodSheetProps } from "./DiscoverSheets";
import { MoreFiltersChip } from "./MoreFiltersChip";
import { HORIZON_LABELS, HorizonTabs } from "./HorizonTabs";
import { primeForecast, useWeather, useWeatherForecast } from "./useWeather";
import styles from "./DiscoverScreen.module.css";

const PANEL_ID = "discover-feed";
const HOUR_MS = 60 * 60 * 1000;
/** Older listings than this get a quiet "last updated" note. */
const STALE_MS = 24 * HOUR_MS;

const HORIZON_PHRASE: Record<Horizon, string> = { today: "today", week: "this week", month: "this month" };
const NEXT_HORIZON: Record<Horizon, Horizon | null> = { today: "week", week: "month", month: null };

type SheetKind = "more" | "filters" | "neighbourhood" | "card" | "privacy" | "location";

// Sheets are their own chunks, off Discover's first load (M8 S6, components/lazySheet.tsx).
const isOpen = (props: { open: boolean }) => props.open;
const MoreSheet = lazySheet<MoreSheetProps>(() => import("./DiscoverSheets").then((m) => m.MoreSheet), isOpen);
const FilterSheet = lazySheet<FilterSheetProps>(() => import("./DiscoverSheets").then((m) => m.FilterSheet), isOpen);
const NeighbourhoodSheet = lazySheet<NeighbourhoodSheetProps>(
  () => import("./DiscoverSheets").then((m) => m.NeighbourhoodSheet),
  isOpen,
);
const CardMenuSheet = lazySheet<CardMenuSheetProps>(() => import("./DiscoverSheets").then((m) => m.CardMenuSheet), isOpen);
const PrivacySheet = lazySheet<PrivacySheetProps>(
  () => import("@/components/privacy/PrivacySheet").then((m) => m.PrivacySheet),
  isOpen,
);
const LocationSheet = lazySheet<LocationSheetProps>(
  () => import("@/components/location/LocationSheet").then((m) => m.LocationSheet),
  isOpen,
);

/**
 * A silent fix from an earlier session (permission already granted) usually lands well within
 * this. The first feed waits for it so it isn't ranked without the origin and then reshuffled;
 * past this, it ranks without and re-ranks once, when the fix arrives.
 */
const ORIGIN_GRACE_MS = 2500;

const subscribeNever = () => () => {};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3:10 pm" today, "Sat Dec 5, 3:10 pm" on another day. */
function asOf(iso: string, now: Date): string {
  const at = new Date(iso);
  const label = formatSlot({ start: iso, end: null, allDay: false }, now);
  return label.startsWith("Today, ") ? formatClock(at) : label;
}

function ago(iso: string, now: Date): string {
  const hours = Math.floor((now.getTime() - Date.parse(iso)) / HOUR_MS);
  return hours < 72 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

/** Filters that exist on a search result (price, category, neighbourhood, walk when it has coordinates). */
function searchMatches(r: SearchResult, f: FeedFilters, origin: LatLng | null): boolean {
  if (f.free && !isFree(r.price)) return false;
  if (f.under25 && !isUnder25(r.price)) return false;
  if (f.categories.length > 0 && !f.categories.includes(r.category)) return false;
  if (f.neighbourhood !== null && r.neighbourhood !== f.neighbourhood) return false;
  return withinWalk(r.lat !== null && r.lng !== null ? { lat: r.lat, lng: r.lng } : null, f, origin);
}

function countCategories(pool: readonly Candidate[], filters: FeedFilters, origin: LatLng | null): Map<Category, number> {
  const counts = new Map<Category, number>();
  const f: FeedFilters = { ...filters, categories: [] };
  for (const c of pool) if (matchesFilters(c, f, origin)) counts.set(c.category, (counts.get(c.category) ?? 0) + 1);
  return counts;
}

/** Neighbourhoods present in the pool, most events first. */
function countNeighbourhoods(
  pool: readonly Candidate[],
  filters: FeedFilters,
  origin: LatLng | null,
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  const f: FeedFilters = { ...filters, neighbourhood: null };
  for (const c of pool) {
    if (c.neighbourhood && matchesFilters(c, f, origin)) counts.set(c.neighbourhood, (counts.get(c.neighbourhood) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function recordFilterUse() {
  recordSignal({ type: "filter", eventId: null, category: null, venue: null });
}

export interface DiscoverScreenProps {
  initialNow: string;
  /** The canonical query the server rendered with. */
  initialQuery: string;
  /** The server's payload for the URL's horizon, so the feed needs no client round trip. null if it failed. */
  initialData?: CandidatesResponse | null;
  /** M7: the forecast the server had ready when it rendered the page, for weather_fit. null = none. */
  initialWeather?: WeatherHour[] | null;
}

export function DiscoverScreen({ initialNow, initialQuery, initialData = null, initialWeather = null }: DiscoverScreenProps) {
  // The URL is the source of truth; replaceState keeps Next's useSearchParams in sync. During
  // hydration we render the server's query instead: offline, the service worker may serve the
  // cached "/" HTML for "/?f=free", and React does not patch mismatched attributes.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const liveQuery = useSearchParams().toString();
  // What we just wrote with replaceState: Next updates useSearchParams a tick later, and without
  // this a controlled checkbox or chip would flick back to the old value for that tick. It applies
  // only while the router still reports the query it was written over.
  const [pending, setPending] = useState<{ query: string; over: string } | null>(null);
  const current = hydrated ? liveQuery : initialQuery;
  const context = parseDiscoveryContext(
    new URLSearchParams(pending && pending.over === current ? pending.query : current),
  );
  const [now, setNow] = useState(() => new Date(initialNow));
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [compact, setCompact] = useState(false);
  const sentinelRef = useRef<HTMLSpanElement>(null);
  const feedRef = useRef<HTMLElement>(null);
  const compactRef = useRef<HTMLDivElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Keep the contextual title and relative times current. It renders with the server's time
  // first, so hydration matches; the first tick corrects a page served from the offline cache.
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  // The compact frosted header appears once the bottom of the inline horizon switch passes under
  // it. A 1 px sentinel at that edge flips intersection state on any scroll step, however small.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const header = compactRef.current;
    if (!sentinel || !header) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const above = !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0);
        // Hiding the header while it holds focus would drop focus: hand it to the main tab first.
        if (!above && header.contains(document.activeElement)) {
          const id = document.activeElement?.id.replace(/^compact-/, "");
          if (id) document.getElementById(id)?.focus({ preventScroll: true });
        }
        setCompact(above);
      },
      { rootMargin: `-${header.offsetHeight}px 0px 0px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  const update = (next: DiscoveryContext) => {
    setPending({ query: serialiseDiscoveryContext(next), over: current });
    window.history.replaceState(null, "", withContext("/", next));
  };

  /* ------------------------------------------------------------ data and ranking */

  const candidates = useCandidates(context.horizon, initialData);
  const privacy = usePrivacy();
  const device = useDeviceSeed();
  const signalsReady = useSignalsReady();
  const summary = useSignalSummary();
  const saves = useSaves();
  const track = useImpressions();
  const weather = useWeather();
  // M7: the forecast known now: the client's, else the one rendered with the page. Never waited for.
  const clientForecast = useWeatherForecast();
  useEffect(() => primeForecast(initialWeather), [initialWeather]);
  const forecast = clientForecast ?? initialWeather;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());

  // Where walks are measured from. The feed ranks (and labels distances) with a settled origin
  // and re-ranks only when its key changes: never while a fix is being taken, and there is no
  // GPS watch, so nothing reshuffles while someone reads.
  const location = useOrigin();
  const [settledOrigin, setSettledOrigin] = useState<{ origin: Origin | null } | null>(null);
  const [graceOver, setGraceOver] = useState(false);
  const firstLocating = location.ready && location.status === "locating" && settledOrigin === null;
  useEffect(() => {
    if (!firstLocating) return;
    const id = window.setTimeout(() => setGraceOver(true), ORIGIN_GRACE_MS);
    return () => window.clearTimeout(id);
  }, [firstLocating]);
  const canSettle = location.ready && (location.status !== "locating" || (settledOrigin === null && graceOver));
  if (canSettle && (settledOrigin === null || (settledOrigin.origin?.key ?? null) !== (location.origin?.key ?? null))) {
    setSettledOrigin({ origin: location.origin });
  }
  const origin = settledOrigin?.origin ?? null;
  const originPoint = origin?.point ?? null;

  // Rank only once everything on the device has loaded, or the first feed reshuffles.
  const data = candidates.data;
  // M7: the forecast isn't part of readiness or of the rank key: a later forecast never re-ranks.
  const deviceReady = privacy.ready && device.ready && signalsReady && saves.ready && settledOrigin !== null;
  // The payload's window has ended (e.g. offline at 06:00 with last night's Today): it describes
  // nothing that is still on, so it is never ranked into a false "nothing on" state.
  const expired = candidates.expired || (data !== null && windowEnded(data.window, now));
  const filters = toFeedFilters(context);
  const rankKey =
    data && deviceReady && !expired
      ? feedKey({
          context: serialiseDiscoveryContext(withQuery(context, "")),
          data,
          seed: device.seed,
          personalisation: privacy.personalisation,
          now,
          origin: origin?.key ?? null,
        })
      : null;

  // The feed is a snapshot: impressions, saves and dismissals during the session never reshuffle
  // what is on screen. It is re-ranked when the horizon, filters, window, data, seed or privacy change.
  const [ranked, setRanked] = useState<{ key: string; feed: Feed } | null>(null);
  if (rankKey !== null && data && ranked?.key !== rankKey) {
    setRanked({
      key: rankKey,
      feed: composeFeed({
        candidates: data.candidates,
        window: data.window,
        now,
        filters,
        signals: summary,
        saved: new Set(saves.saved.map((s) => s.id)),
        seed: device.seed,
        personalisation: privacy.personalisation,
        origin: originPoint,
        weather: forecast,
      }),
    });
  }
  const feed = ranked && ranked.key === rankKey ? ranked.feed : null;

  // Picker options: counted over this horizon with the other filters applied, and only events the
  // feed could show now (a slot left in the window), so a count never promises an ended event.
  const pool = useMemo(() => {
    if (!data || expired) return [];
    const windowEnd = Date.parse(data.window.end);
    return data.candidates.filter(
      (c) => !summary.dismissed.has(c.id) && !hidden.has(c.id) && nextSlot(c, now, windowEnd) !== null,
    );
  }, [data, expired, summary.dismissed, hidden, now]);
  // Cheap (one pass over at most a few thousand candidates), so not memoised.
  const categoryCounts = countCategories(pool, filters, originPoint);
  const neighbourhoods = countNeighbourhoods(pool, filters, originPoint);

  /* ------------------------------------------------------------ horizon and filters */

  const scrollToFeedTop = () => {
    const el = feedRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - (compactRef.current?.offsetHeight ?? 0);
    if (window.scrollY > top) window.scrollTo({ top });
  };

  const setHorizon = (horizon: Horizon) => {
    if (horizon === context.horizon) return;
    update({ ...context, horizon });
    // Reset to the top of the feed, not the top of the page (UX_DESIGN §3.1).
    scrollToFeedTop();
  };

  const changeFilters = (next: DiscoveryContext) => {
    // A choice that changes nothing (a double tap, the chosen segment again) writes and records nothing.
    if (serialiseDiscoveryContext(next) === serialiseDiscoveryContext(context)) return;
    update(next);
    recordFilterUse();
  };

  /* ------------------------------------------------------------ location */

  const [locationReason, setLocationReason] = useState<LocationReason>("walk");
  // The walk threshold chosen in the filter sheet while there was no origin; null = keep the current one.
  const [walkAsk, setWalkAsk] = useState<WalkThreshold | null>(null);
  const openLocation = (reason: LocationReason) => {
    setLocationReason(reason);
    setSheet("location");
  };
  const walkOn = context.filters.includes("walk");
  // The walk filter narrows only with an origin, so the chip reads as on only then.
  const walkActive = walkOn && origin !== null;

  // "Near me": with an origin it is a plain toggle. Without one, the first tap asks where from
  // (the location pre-prompt or a start point) and doesn't filter until there is an answer.
  const onWalkChip = () => {
    if (origin) changeFilters(toggleFilter(context, "walk"));
    else {
      setWalkAsk(null);
      openLocation("walk");
    }
  };
  // The filter sheet's walk choice: the same flow as the chip, with a threshold.
  const chooseWalk = (minutes: WalkThreshold | null) => {
    if (minutes !== null && !origin) {
      setWalkAsk(minutes);
      openLocation("walk");
    } else changeFilters(withWalk(context, minutes));
  };
  const onLocationReady = () => {
    // Idempotent: a second report (double tap) finds the filter already on and writes nothing.
    if (locationReason === "walk") changeFilters(withWalk(context, walkAsk ?? context.walkThreshold));
  };
  const originLabel =
    origin?.source === "start" ? `from ${origin.label}` : !origin && location.status === "outside" ? "Browsing Toronto" : null;

  /* ------------------------------------------------------------ search */

  const searching = context.query !== "";
  const [searchOpen, setSearchOpen] = useState(searching);
  const [draft, setDraft] = useState(context.query);
  const search = useSearch(context.query);
  const feedScroll = useRef(0);
  const wasSearching = useRef(searching);

  // Results replace the feed body; leaving search puts the feed back where it was.
  useLayoutEffect(() => {
    if (searching === wasSearching.current) return;
    wasSearching.current = searching;
    if (searching) scrollToFeedTop();
    else window.scrollTo({ top: feedScroll.current });
  }, [searching]);

  const setQuery = (value: string) => {
    if (!searching && value.trim() !== "") feedScroll.current = window.scrollY;
    setDraft(value);
    update(withQuery(context, value));
  };

  const openSearch = () => {
    // Synchronous, inside the tap: iOS only raises the keyboard for a focus() in the gesture.
    flushSync(() => setSearchOpen(true));
    inputRef.current?.focus();
  };

  const refocusSearch = useRef(false);
  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    refocusSearch.current = true;
  };

  // Back to the button that opened the field, once it is in the DOM again.
  useEffect(() => {
    if (searchOpen || !refocusSearch.current) return;
    refocusSearch.current = false;
    searchButtonRef.current?.focus();
  }, [searchOpen]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    }
  };

  const results = search.results.filter((r) => searchMatches(r, filters, originPoint));

  /* ------------------------------------------------------------ card actions */

  const [menuTarget, setMenuTarget] = useState<CardEvent | null>(null);
  const [undo, setUndo] = useState<{ id: string; event: CardEvent } | null>(null);
  const contextQuery = serialiseDiscoveryContext(context);

  const dismiss = useCallback((event: CardEvent) => {
    setHidden((prev) => new Set(prev).add(event.id));
    recordSignal({ type: "dismiss", eventId: event.id, category: event.category, venue: event.venue, ...event.fields });
    setUndo({ id: `${event.id}:${Date.now()}`, event });
  }, []);

  const undoDismiss = () => {
    if (!undo) return;
    const { event } = undo;
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(event.id);
      return next;
    });
    recordSignal({ type: "undismiss", eventId: event.id, category: event.category, venue: event.venue, ...event.fields });
    setUndo(null);
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(event.id)}"] a`)?.focus();
    });
  };

  const endUndo = useCallback(() => {
    // The toast is going away: don't leave keyboard focus on nothing.
    if (document.activeElement?.closest("[data-undo-toast]")) feedRef.current?.focus({ preventScroll: true });
    setUndo(null);
  }, []);

  const openMenu = useCallback((event: CardEvent) => {
    setMenuTarget(event);
    setSheet("card");
  }, [setMenuTarget, setSheet]);
  const actions = useFeedActionsValue({
    now,
    horizon: context.horizon,
    contextQuery,
    isSaved: saves.isSaved,
    toggleSave: saves.toggle,
    openMenu,
    dismiss,
    track,
    origin,
  });

  /* ------------------------------------------------------------ render */

  const title = contextualTitle(context.horizon, now);
  const phrase = HORIZON_PHRASE[context.horizon];
  // Without an origin "f=walk" narrows nothing (and its chip reads as off), so it isn't a filter here.
  const filtered = hasFilters(context, origin !== null);
  const nextHorizon = NEXT_HORIZON[context.horizon];
  const showOffline = candidates.offline && data !== null;
  const stale = data?.dataAsOf && now.getTime() - Date.parse(data.dataAsOf) > STALE_MS ? data.dataAsOf : null;
  const price = priceChoice(context);
  // The body cross-fades when the horizon or a filter changes (UX rule 3); the query swaps its own view.
  const bodyKey = serialiseDiscoveryContext(withQuery(context, ""));

  const refresh = () => {
    candidates.retry();
    device.bump(); // a new diversity seed: the feed reshuffles on purpose
    setSheet(null);
    scrollToFeedTop();
  };

  let body;
  if (data && expired && candidates.offline) {
    // Offline with only a copy whose window has ended: say so instead of ranking it into a false
    // "nothing on". The hook reloads by itself once the connection is back.
    body = (
      <div className={styles.notice} role="status" data-testid="ended-state">
        <EmptyState
          title="These listings have ended"
          action={
            <div className={styles.thinActions}>
              {nextHorizon ? (
                <Button variant="secondary" onClick={() => setHorizon(nextHorizon)}>
                  See {HORIZON_LABELS[nextHorizon].toLowerCase()}
                </Button>
              ) : null}
              <Button variant="quiet" onClick={candidates.retry}>
                Try again
              </Button>
            </div>
          }
        >
          You’re offline, and the copy on this device ran until {asOf(data.window.end, now)}. Reconnect to see what’s on{" "}
          {phrase}.
        </EmptyState>
      </div>
    );
  } else if (!data || expired) {
    // No data, or an ended window being reloaded online: the skeleton (or the error if it failed).
    body =
      candidates.state === "error" ? (
        <div className={styles.notice} role="alert">
          <EmptyState
            title="Couldn’t load events"
            action={
              <Button variant="secondary" onClick={candidates.retry}>
                Try again
              </Button>
            }
          >
            {candidates.offline
              ? `You’re offline, and there’s no saved copy of ${phrase} on this device yet.`
              : "The connection dropped or something went wrong on our side."}
          </EmptyState>
        </div>
      ) : (
        <FeedSkeleton />
      );
  } else if (!feed) {
    body = <FeedSkeleton />;
  } else {
    body = (
      <>
        {candidates.fromCache && !candidates.offline ? (
          <p className={styles.note}>
            Couldn’t refresh, showing what we had at {asOf(data.generatedAt, now)}.{" "}
            <button type="button" className={styles.inlineAction} onClick={candidates.retry}>
              Try again
            </button>
          </p>
        ) : null}
        {stale ? <p className={styles.note}>Listings last updated {ago(stale, now)}</p> : null}
        {feed.thin ? (
          <div className={styles.thin} data-testid="thin-state">
            <EmptyState
              title={
                feed.eligible === 0
                  ? filtered
                    ? "Nothing with these filters"
                    : `Nothing listed ${phrase}`
                  : filtered
                    ? "Quiet one with these filters"
                    : `A quiet one ${phrase}`
              }
              action={
                <div className={styles.thinActions}>
                  {nextHorizon ? (
                    <Button variant="secondary" onClick={() => setHorizon(nextHorizon)}>
                      See {HORIZON_LABELS[nextHorizon].toLowerCase()}
                    </Button>
                  ) : null}
                  {filtered ? (
                    <Button variant="quiet" onClick={() => changeFilters(clearFilters(context))}>
                      Clear filters
                    </Button>
                  ) : null}
                </div>
              }
            >
              {feed.eligible === 0
                ? `No events ${phrase}${filtered ? " match them" : ""}.`
                : `${plural(feed.eligible, "event")} ${phrase}${filtered ? " with these filters" : ""}.`}
            </EmptyState>
          </div>
        ) : null}
        <FeedBlocks blocks={feed.blocks} hidden={hidden} />
      </>
    );
  }

  let searchBody = null;
  if (searching) {
    const heading = (
      <h2 className={styles.resultsTitle} id="search-results-title">
        {search.state === "ready" ? `${plural(results.length, "result")} for “${context.query}”` : `Search for “${context.query}”`}
      </h2>
    );
    searchBody = (
      <section aria-labelledby="search-results-title" data-testid="search-results">
        {heading}
        {search.state === "idle" ? (
          <p className={styles.note}>Type at least 2 letters.</p>
        ) : search.state === "loading" ? (
          <>
            <p role="status" className="visually-hidden">
              Searching
            </p>
            <RowsSkeleton count={5} />
          </>
        ) : search.state === "error" ? (
          <p className={styles.note} role="alert">
            {search.offline ? "Search needs a connection. The feed still works offline." : "Search isn’t working right now. Try again in a moment."}
          </p>
        ) : results.length === 0 ? (
          <EmptyState
            title="No matches"
            action={
              filtered && search.results.length > 0 ? (
                <Button variant="quiet" onClick={() => changeFilters(clearFilters(context))}>
                  Clear filters ({plural(search.results.length - results.length, "hidden result")})
                </Button>
              ) : null
            }
          >
            Try a venue, a neighbourhood or a different word.
          </EmptyState>
        ) : (
          <ul className={styles.results}>
            {results.map((r) => (
              <li key={r.id}>
                <SearchRow result={r} />
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  return (
    <FeedActionsContext.Provider value={actions}>
      <main className={`column ${styles.screen}`}>
        <header className={styles.header} data-testid="discover-header">
          <div className={styles.topRow}>
            {searchOpen ? (
              <div className={styles.searchRow}>
                <form
                  role="search"
                  className={styles.searchForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    inputRef.current?.blur(); // hides the iOS keyboard; results are already live
                  }}
                >
                  <Icon name="search" size={20} />
                  <label htmlFor="discover-search" className="visually-hidden">
                    Search events
                  </label>
                  <input
                    ref={inputRef}
                    id="discover-search"
                    className={styles.searchInput}
                    type="search"
                    value={draft}
                    placeholder="Events, venues, neighbourhoods"
                    enterKeyHint="search"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={SEARCH_MAX_CHARS}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
                    onKeyDown={onSearchKey}
                  />
                  {draft ? (
                    <button
                      type="button"
                      className={styles.clearSearch}
                      aria-label="Clear search"
                      onClick={() => {
                        setQuery("");
                        inputRef.current?.focus();
                      }}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  ) : null}
                </form>
                <button type="button" className={styles.cancel} onClick={closeSearch}>
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <span className={styles.wordmark}>afield</span>
                {showOffline ? (
                  <span className={styles.offlinePill} role="status" data-testid="offline-pill">
                    <span className={styles.pillText}>Offline · as of {asOf(data.generatedAt, now)}</span>
                  </span>
                ) : weather ? (
                  <span className={styles.weather} data-testid="weather">
                    <span className="visually-hidden">Weather now: </span>
                    {weather.text}
                  </span>
                ) : null}
                {originLabel && !showOffline ? (
                  <button
                    type="button"
                    className={styles.origin}
                    data-testid="origin-label"
                    aria-haspopup="dialog"
                    aria-label={`Walk times ${originLabel === "Browsing Toronto" ? "hidden: browsing Toronto" : originLabel}. Change starting point`}
                    onClick={() => openLocation("locate")}
                  >
                    {originLabel}
                  </button>
                ) : null}
                <div className={styles.actions}>
                  <CircleButton ref={searchButtonRef} icon="search" label="Search" onClick={openSearch} />
                  <CircleButton
                    icon="more"
                    label="Settings and more"
                    aria-haspopup="dialog"
                    onClick={() => setSheet("more")}
                  />
                </div>
              </>
            )}
          </div>
          <h1 className={`hero-title ${styles.title}`} data-long={title.length > 18 || undefined}>
            {title}
          </h1>
          <div className={styles.tabs}>
            <HorizonTabs value={context.horizon} onChange={setHorizon} idPrefix="tab" panelId={PANEL_ID} />
            <span ref={sentinelRef} className={styles.sentinel} aria-hidden="true" />
          </div>
          <div role="group" aria-label="Filters" className={styles.chips}>
            <Chip pressed={price === "free"} onClick={() => changeFilters(withPrice(context, price === "free" ? "any" : "free"))}>
              Free
            </Chip>
            <Chip
              pressed={walkActive}
              aria-haspopup={origin ? undefined : "dialog"}
              aria-describedby={`${PANEL_ID}-walk-hint`}
              onClick={onWalkChip}
            >
              Near me
            </Chip>
            <MoreFiltersChip count={sheetFilterCount(context, origin !== null)} onClick={() => setSheet("filters")} />
          </div>
        </header>

        <section
          ref={feedRef}
          id={PANEL_ID}
          role="tabpanel"
          aria-labelledby={`tab-${context.horizon}`}
          tabIndex={0}
          className={styles.feed}
        >
          {searchBody}
          <div key={bodyKey} className={styles.fade} hidden={searching}>
            {body}
          </div>
        </section>
      </main>

      <div
        ref={compactRef}
        className={`glass ${styles.compactHeader}`}
        data-testid="compact-header"
        data-visible={compact || undefined}
        aria-hidden={!compact}
        inert={!compact}
      >
        <div className="column">
          <HorizonTabs value={context.horizon} onChange={setHorizon} idPrefix="compact-tab" panelId={PANEL_ID} />
        </div>
      </div>

      <MoreSheet
        open={sheet === "more"}
        onClose={() => setSheet(null)}
        onRefresh={refresh}
        onPrivacy={() => setSheet("privacy")}
        onLocation={() => openLocation("locate")}
        refreshing={candidates.state === "loading"}
        weatherCredit={weather?.attribution ?? null}
      />
      <FilterSheet
        open={sheet === "filters"}
        onClose={() => setSheet(null)}
        walk={walkActive ? context.walkThreshold : null}
        walkAsks={origin === null}
        walkHint={
          origin
            ? `From ${origin.source === "start" ? origin.label : "where you are"}`
            : "Asks where you’re starting from first"
        }
        onWalk={chooseWalk}
        price={price}
        onPrice={(p) => changeFilters(withPrice(context, p))}
        categories={context.categories}
        counts={categoryCounts}
        onCategories={(categories) => changeFilters(withCategories(context, categories))}
        neighbourhood={context.neighbourhood}
        onNeighbourhood={() => setSheet("neighbourhood")}
        active={sheetFilterCount(context, origin !== null)}
        onClear={() => changeFilters(clearFilters(context))}
      />
      <NeighbourhoodSheet
        open={sheet === "neighbourhood"}
        onClose={() => setSheet(null)}
        selected={context.neighbourhood}
        options={neighbourhoods}
        onChange={(n) => changeFilters(withNeighbourhood(context, n))}
      />
      <CardMenuSheet
        target={menuTarget}
        open={sheet === "card"}
        onClose={() => setSheet(null)}
        href={menuTarget ? actions.href(menuTarget.snapshot.id, menuTarget.snapshot.slug) : "/"}
        saved={menuTarget ? saves.isSaved(menuTarget.id) : false}
        onToggleSave={() => menuTarget && void saves.toggle(menuTarget.snapshot, menuTarget.fields)}
        onDismiss={() => {
          setSheet(null);
          if (menuTarget) dismiss(menuTarget);
        }}
      />
      <PrivacySheet open={sheet === "privacy"} onClose={() => setSheet(null)} />
      <LocationSheet
        open={sheet === "location"}
        onClose={() => setSheet(null)}
        reason={locationReason}
        onReady={onLocationReady}
      />
      <span id={`${PANEL_ID}-walk-hint`} hidden>
        {origin
          ? `Within a ${context.walkThreshold}-minute walk from ${origin.source === "start" ? origin.label : "where you are"}`
          : "Asks where you’re starting from first"}
      </span>
      <UndoToast
        id={undo?.id ?? null}
        message={undo ? `Hidden: ${undo.event.title}` : ""}
        onUndo={undoDismiss}
        onDone={endUndo}
        takeFocus
      />
    </FeedActionsContext.Provider>
  );
}
