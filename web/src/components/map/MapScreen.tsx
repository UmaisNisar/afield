"use client";

import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useEffectEvent,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/Button";
import { Chip } from "@/components/Chip";
import { CircleButton } from "@/components/CircleButton";
import { Icon } from "@/components/Icon";
import { FilterSheet, NeighbourhoodSheet } from "@/components/discover/DiscoverSheets";
import { MoreFiltersChip } from "@/components/discover/MoreFiltersChip";
import { HORIZON_LABELS } from "@/components/discover/HorizonTabs";
import { eventPath } from "@/components/feed/FeedActions";
import { LocationSheet, type LocationReason } from "@/components/location/LocationSheet";
import { isUpcoming } from "@/components/saved/savedModel";
import { useCandidates } from "@/lib/client/candidates";
import { SEARCH_MAX_CHARS, normaliseQuery, useSearch } from "@/lib/client/search";
import type { Candidate, Category, SearchResult } from "@/lib/contracts";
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
  withNeighbourhood,
  withPrice,
  withWalk,
  parseQuery,
  withQuery,
  type DiscoveryContext,
  type Horizon,
  type WalkThreshold,
} from "@/lib/discovery-context";
import type { LatLng } from "@/lib/geo/distance";
import { useOrigin, walkFrom } from "@/lib/geo/origin";
import { originState } from "@/lib/geo/origin-core";
import { FOCUS_ZOOM, DEFAULT_CAMERA } from "@/lib/map/config";
import { fromFeedItem, fromSearchResult, type MapEvent } from "@/lib/map/events";
import { FEATURED_COUNT, buildMarkers, groupByLocation, locationKey } from "@/lib/map/geojson";
import { mapHref, parseMapParams } from "@/lib/map/params";
import { MAX_CAROUSEL, readMapSession, writeMapSession, type Camera, type Detent } from "@/lib/map/session";
import { boundsOf, inViewport, type Bounds } from "@/lib/map/viewport";
import {
  feedKey,
  isFree,
  isUnder25,
  matchesFilters,
  nextSlot,
  rankList,
  windowEnded,
  withinWalk,
  type FeedFilters,
  type FeedItem,
} from "@/lib/ranking";
import { signalFields, type SignalFields } from "@/lib/ranking/profile";
import { useSaves } from "@/lib/store/saves";
import { useDeviceSeed, usePrivacy } from "@/lib/store/settings";
import { useSignalSummary, useSignalsReady, recordSignal } from "@/lib/store/signals";
import type { EngineHandlers, MapEngine, View } from "./engine";
import { MapCardSkeleton, MapListRow, MapPreviewCard } from "./MapEventViews";
import { HorizonSheet } from "./HorizonSheet";
import { MapCarousel } from "./MapCarousel";
import { MapSheet } from "./MapSheet";
import { useEventDetails } from "./useEventDetails";
import styles from "./MapChrome.module.css";
import content from "./MapContent.module.css";

const HORIZON_PHRASE: Record<Horizon, string> = { today: "today", week: "this week", month: "this month" };
/** UX_DESIGN §3.3: the viewport list follows the map, debounced. */
const VIEWPORT_DEBOUNCE_MS = 300;
/** Rows rendered at a time in the Expanded list (Month can hold over a thousand in view). */
const LIST_PAGE = 60;

type SheetKind = "horizon" | "filters" | "neighbourhood" | "location";
type EngineState = "loading" | "ready" | "failed";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Filters a search result can be checked against (it has no slots or image). */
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

function countNeighbourhoods(pool: readonly Candidate[], filters: FeedFilters, origin: LatLng | null) {
  const counts = new Map<string, number>();
  const f: FeedFilters = { ...filters, neighbourhood: null };
  for (const c of pool) {
    if (c.neighbourhood && matchesFilters(c, f, origin)) counts.set(c.neighbourhood, (counts.get(c.neighbourhood) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * The Map screen (UX_DESIGN §3.3, MAP_AND_LOCATION §1). Mounted once by MapHost and kept alive
 * on other routes (`active` false): while hidden it holds its last URL state and does no work.
 */
export function MapScreen({ active }: { active: boolean }) {
  /* ------------------------------------------------------------ URL state */

  // The URL is the source of truth (DiscoveryContext + map params). replaceState updates Next's
  // useSearchParams a tick late, so the value just written is used until the router catches up.
  const liveQuery = useSearchParams().toString();
  const [pending, setPending] = useState<{ query: string; over: string } | null>(null);
  // Done once the router has caught up, or once Map is left: the persistent mount must never
  // replay an old write over a URL changed elsewhere (e.g. a filter turned off on Discover).
  if (pending && (!active || liveQuery === pending.query)) setPending(null);
  const effective = pending && active && pending.over === liveQuery ? pending.query : liveQuery;
  const [held, setHeld] = useState(effective);
  if (active && held !== effective) setHeld(effective);
  const query = active ? effective : held;
  // Memoised: hook values are immutable to the React Compiler, so derived memos below hold.
  const context = useMemo(() => parseDiscoveryContext(new URLSearchParams(query)), [query]);
  const mapParams = useMemo(() => parseMapParams(new URLSearchParams(query)), [query]);
  const contextQuery = serialiseDiscoveryContext(context);

  const write = (next: DiscoveryContext, saved = mapParams.saved) => {
    const href = mapHref(next, { saved });
    const at = href.indexOf("?");
    // Normalised like useSearchParams().toString() (commas as %2C), so the catch-up test matches.
    setPending({ query: new URLSearchParams(at === -1 ? "" : href.slice(at + 1)).toString(), over: liveQuery });
    window.history.replaceState(null, "", href);
  };

  const changeFilters = (next: DiscoveryContext) => {
    // A choice that changes nothing (a double tap, the chosen segment again) writes and records nothing.
    if (serialiseDiscoveryContext(next) === contextQuery) return;
    write(next);
    recordSignal({ type: "filter", eventId: null, category: null, venue: null });
  };

  /* ------------------------------------------------------------ clock */

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(new Date());
    const id = window.setInterval(tick, 60_000);
    tick();
    return () => window.clearInterval(id);
  }, [active]);

  /* ------------------------------------------------------------ data and ranking (plan D5) */

  const candidates = useCandidates(context.horizon);
  const privacy = usePrivacy();
  const device = useDeviceSeed();
  const signalsReady = useSignalsReady();
  const summary = useSignalSummary();
  const saves = useSaves();
  const location = useOrigin();
  const origin = location.origin;
  const originPoint = origin?.point ?? null;

  const data = candidates.data;
  const expired = candidates.expired || (data !== null && windowEnded(data.window, now));
  const deviceReady = privacy.ready && device.ready && signalsReady && saves.ready && location.ready;
  const filters = toFeedFilters(context);
  const baseKey =
    data && deviceReady && !expired
      ? feedKey({
          context: serialiseDiscoveryContext(withQuery(context, "")),
          data,
          seed: device.seed,
          personalisation: privacy.personalisation,
          now,
        })
      : null;
  const rankKey = baseKey === null ? null : `${baseKey}|${origin?.key ?? "-"}`;

  // A snapshot, like Discover's feed: impressions and saves never reorder what is on screen. Only
  // ranked while the screen is showing.
  const [ranked, setRanked] = useState<{ key: string; items: FeedItem[] } | null>(null);
  if (active && rankKey !== null && data && ranked?.key !== rankKey) {
    setRanked({
      key: rankKey,
      items: rankList({
        candidates: data.candidates,
        window: data.window,
        now,
        filters,
        signals: summary,
        saved: new Set(saves.saved.map((s) => s.id)),
        seed: device.seed,
        personalisation: privacy.personalisation,
        origin: originPoint,
      }),
    });
  }
  const rankedItems = ranked && ranked.key === rankKey ? ranked.items : null;

  /* ------------------------------------------------------------ what is on the map */

  const searching = normaliseQuery(context.query) !== null;
  const search = useSearch(active ? context.query : "");
  const savedMode = mapParams.saved && !searching;

  const upcomingSaved = useMemo(
    () => (savedMode ? saves.saved.filter((s) => s.status !== "cancelled" && s.status !== "missing" && isUpcoming(s, now)) : []),
    [savedMode, saves.saved, now],
  );
  const candidateById = useMemo(() => new Map((data?.candidates ?? []).map((c) => [c.id, c])), [data]);
  const rankedById = useMemo(() => new Map((rankedItems ?? []).map((i) => [i.candidate.id, i])), [rankedItems]);

  // Saves beyond this horizon's candidates: fetched one by one (their places aren't stored on the device).
  const savedToFetch = useMemo(
    () => upcomingSaved.filter((s) => !candidateById.has(s.id)).map((s) => s.id),
    [upcomingSaved, candidateById],
  );
  const savedFetch = useEventDetails(savedToFetch);

  const base = useMemo(() => {
    let list: MapEvent[] = [];
    let missing = 0;
    let top = 0;
    if (savedMode) {
      const fetchedById = new Map(savedFetch.events.map((e) => [e.id, e]));
      for (const s of upcomingSaved) {
        const item = rankedById.get(s.id);
        const c = candidateById.get(s.id);
        const slot = s.next ?? c?.slots[0];
        const e = item
          ? fromFeedItem(item)
          : c && slot
            ? fromFeedItem({ candidate: c, slot, score: 0, bucket: "quality", explanation: null })
            : (fetchedById.get(s.id) ?? null);
        if (e) list.push(e);
        else missing++;
      }
    } else if (searching) {
      for (const r of search.results) {
        if (!searchMatches(r, filters, originPoint)) continue;
        const e = fromSearchResult(r);
        if (e) list.push(e);
        else missing++;
      }
    } else if (rankedItems) {
      list = rankedItems.map(fromFeedItem).filter((e): e is MapEvent => e !== null);
      top = FEATURED_COUNT;
    }
    return { events: list, unplotted: missing, featured: top };
    // filters is derived from the URL each render; contextQuery stands in for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedMode, searching, upcomingSaved, rankedById, candidateById, savedFetch.events, search.results, rankedItems, contextQuery, originPoint]);
  const { unplotted, featured } = base;
  const baseById = useMemo(() => new Map(base.events.map((e) => [e.id, e])), [base.events]);

  const dataLoading = savedMode
    ? !saves.ready || savedFetch.loading
    : searching
      ? search.state === "loading"
      : rankedItems === null && candidates.state !== "error";

  /* ------------------------------------------------------------ session state (camera, selection, detent) */

  const [initial] = useState(readMapSession);
  const [selectedId, setSelectedId] = useState<string | null>(initial.selectedId);
  const [carousel, setCarousel] = useState<readonly string[]>(initial.carousel);
  const [detent, setDetent] = useState<Detent>(initial.detent);
  /** The camera to persist. Never one placed by Locate on a GPS fix (PRIVACY: the fix is memory only). */
  const cameraRef = useRef<Camera | null>(initial.camera);
  const locatedRef = useRef(false);
  const modeKey = savedMode ? "saved" : searching ? `q:${context.query}` : "events";

  // `?e=` (Show on map from detail): an event outside what this mode shows is fetched and kept
  // ("pinned") on the map, but only while it is the selection in the context it was asked for:
  // it never lingers in another mode, horizon or filter set, and it never counts as "in view".
  const focusId = active ? mapParams.eventId : null;
  const focusFetch = useEventDetails(focusId && !dataLoading && !baseById.has(focusId) ? [focusId] : []);
  const [pinned, setPinned] = useState<{ event: MapEvent; key: string } | null>(null);
  const pinKey = `${modeKey}|${contextQuery}`;
  const pinnedEvent =
    pinned && pinned.key === pinKey && pinned.event.id === selectedId && !baseById.has(pinned.event.id) ? pinned.event : null;
  // The view it was pinned in changed (mode, horizon, filters, search): drop the pin for good, with
  // its selection, so returning to that view doesn't bring it back unasked.
  if (active && pinned && pinned.key !== pinKey) {
    const id = pinned.event.id;
    setPinned(null);
    if (!baseById.has(id)) {
      if (selectedId === id) setSelectedId(null);
      if (carousel.includes(id)) setCarousel(carousel.filter((c) => c !== id));
    }
  }
  const events = useMemo(() => (pinnedEvent ? [...base.events, pinnedEvent] : base.events), [base.events, pinnedEvent]);

  const markers = useMemo(() => buildMarkers(events, featured), [events, featured]);
  const groups = useMemo(() => groupByLocation(events), [events]);
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);

  // M6: what a map signal records. A bucket only for the ranked horizon's own markers: saved and
  // search markers weren't ranked into one.
  const rankedView = !savedMode && !searching;
  const fieldsOf = useCallback(
    (e: MapEvent): SignalFields =>
      signalFields(
        { subcategories: e.candidate?.subcategories ?? [], price: e.price, neighbourhood: e.neighbourhood },
        e.slot,
        rankedView ? rankedById.get(e.id)?.bucket : undefined,
      ),
    [rankedView, rankedById],
  );

  // A new mode (saved view, a search, back to the horizon) makes the old carousel meaningless.
  const [mode, setMode] = useState(modeKey);
  if (active && mode !== modeKey) {
    setMode(modeKey);
    setSelectedId(null);
    setCarousel([]);
    if (detent === "card") setDetent("peek");
  }

  const carouselEvents = carousel.map((id) => byId.get(id)).filter((e): e is MapEvent => !!e);
  const cardAllowed = carouselEvents.length > 0 || (dataLoading && carousel.length > 0);
  const allowed: Detent[] = cardAllowed ? ["peek", "card", "expanded"] : ["peek", "expanded"];
  const shownDetent: Detent = detent === "card" && !cardAllowed ? "peek" : detent;
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  const selectedKey = selected ? locationKey(selected.lat, selected.lng) : null;

  const persisted = useRef({ selectedId, carousel, detent: shownDetent });
  useEffect(() => {
    persisted.current = { selectedId, carousel, detent: shownDetent };
    if (active) writeMapSession({ camera: cameraRef.current, selectedId, carousel, detent: shownDetent });
  }, [active, selectedId, carousel, shownDetent]);

  /* ------------------------------------------------------------ the map engine (lazy) */

  const screenRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const cardProbe = useRef<HTMLSpanElement>(null);
  const peekProbe = useRef<HTMLSpanElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const [engineState, setEngineState] = useState<EngineState>("loading");
  const [tilesFailed, setTilesFailed] = useState(false);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [reducedMotion] = useState(prefersReducedMotion);

  const cardInset = () => cardProbe.current?.offsetHeight ?? 0;
  const peekInset = () => peekProbe.current?.offsetHeight ?? 0;


  /* ------------------------------------------------------------ selection */

  // The list and the count are the mode's own events in view; a pinned event is shown, not counted.
  const visible = useMemo(() => inViewport(base.events, bounds), [base.events, bounds]);
  // A carousel restored from session state opens on its selected card (nonce 0: no animation).
  const [scrollTo, setScrollTo] = useState<{ id: string; nonce: number } | null>(() =>
    initial.selectedId && initial.carousel.includes(initial.selectedId) ? { id: initial.selectedId, nonce: 0 } : null,
  );
  const requestScroll = (id: string) => setScrollTo((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));

  const openCarousel = (ids: string[], id: string) => {
    const list = ids.includes(id) ? ids : [id, ...ids];
    const capped = list.indexOf(id) < MAX_CAROUSEL ? list.slice(0, MAX_CAROUSEL) : [id, ...list.slice(0, MAX_CAROUSEL - 1)];
    setCarousel(capped);
    setSelectedId(id);
    setDetent("card");
    requestScroll(id);
  };

  const selectGroup = (key: string) => {
    const group = groups.get(key);
    const first = group?.events[0];
    if (!group || !first) return;
    // A stack (same venue): the carousel holds just those. One event: it and what's in view.
    const ids = group.events.length > 1 ? group.events.map((e) => e.id) : visible.map((e) => e.id);
    openCarousel(ids, first.id);
    engineRef.current?.panTo(first, cardInset());
    recordSignal({ type: "map_select", eventId: first.id, category: first.category, venue: first.venue, ...fieldsOf(first) });
  };

  const clearSelection = () => {
    setSelectedId(null);
    setCarousel([]);
    setDetent((d) => (d === "card" ? "peek" : d));
  };

  const onSettle = (id: string) => {
    if (id === selectedId) return;
    const e = byId.get(id);
    if (!e) return;
    setSelectedId(id);
    engineRef.current?.panTo(e, cardInset()); // pans, zoom unchanged (UX_DESIGN §3.3)
  };

  // The engine keeps one set of handlers for its life; these read the latest state.
  const onEngineReady = useEffectEvent(() => {
    setEngineState("ready");
    const engine = engineRef.current;
    if (engine) setBounds(engine.view().bounds);
  });
  const onEngineTiles = useEffectEvent((failed: boolean) => setTilesFailed(failed));
  const onEngineMoveEnd = useEffectEvent((view: View) => setBounds(view.bounds));
  const onEngineMarker = useEffectEvent((key: string) => selectGroup(key));
  const onEngineBackground = useEffectEvent(() => {
    if (shownDetent === "card") clearSelection();
  });

  useEffect(() => {
    let cancelled = false;
    let engine: MapEngine | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const proxy: EngineHandlers = {
      onReady: () => onEngineReady(),
      onTilesFailed: (failed) => onEngineTiles(failed),
      onMoveEnd: (view, user) => {
        // A camera Locate put on a GPS fix stays in memory only (PRIVACY): it is persisted again
        // once the person moves the map themselves.
        if (user) locatedRef.current = false;
        if (!locatedRef.current) {
          cameraRef.current = view.camera;
          writeMapSession({ camera: view.camera, ...persisted.current });
        }
        clearTimeout(timer);
        timer = setTimeout(() => onEngineMoveEnd(view), VIEWPORT_DEBOUNCE_MS);
      },
      onMarkerTap: (key) => onEngineMarker(key),
      onBackgroundTap: () => onEngineBackground(),
    };
    import("./engine")
      .then(({ createEngine }) => {
        const el = containerRef.current;
        if (cancelled || !el) return;
        try {
          engine = createEngine(el, cameraRef.current ?? DEFAULT_CAMERA, proxy, prefersReducedMotion());
          engineRef.current = engine;
        } catch {
          setEngineState("failed"); // no WebGL: the list still works
        }
      })
      .catch(() => {
        if (!cancelled) setEngineState("failed"); // the chunk didn't load (offline, never cached)
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      engine?.destroy();
      engineRef.current = null;
    };
  }, []);

  // Keep the engine in step with React state.
  useEffect(() => {
    if (engineState === "ready") engineRef.current?.setMarkers(markers);
  }, [engineState, markers]);
  useEffect(() => {
    if (engineState === "ready") engineRef.current?.setSelected(selectedKey);
  }, [engineState, selectedKey]);
  const gpsPoint = origin?.source === "gps" ? origin.point : null;
  useEffect(() => {
    if (engineState === "ready") engineRef.current?.setUser(gpsPoint);
  }, [engineState, gpsPoint]);
  useEffect(() => {
    if (active && engineState === "ready") engineRef.current?.resize();
  }, [active, engineState]);

  /* ------------------------------------------------------------ ?e= (Show on map from detail) */

  const handledFocus = useRef<string | null>(null);
  const consumeFocus = useEffectEvent((id: string) => {
    let e = baseById.get(id) ?? null;
    if (!e) {
      e = focusFetch.events.find((x) => x.id === id) ?? null;
      if (e) setPinned({ event: e, key: pinKey });
    }
    handledFocus.current = id;
    if (e) {
      const group = groups.get(locationKey(e.lat, e.lng));
      openCarousel(group && group.events.length > 1 ? group.events.map((g) => g.id) : [e.id], e.id);
      engineRef.current?.focus(e, FOCUS_ZOOM, cardInset(), true);
    }
    // Consumed (or nothing to show): back from detail restores this from session state, not the URL.
    write(context);
  });
  const focusReady =
    focusId !== null && engineState !== "loading" && !dataLoading && (baseById.has(focusId) || !focusFetch.loading);
  useEffect(() => {
    // Once the parameter is gone (consumed, or Map left), the next "Show on map" for the same
    // event must focus it again.
    if (focusId === null) handledFocus.current = null;
    else if (focusReady && handledFocus.current !== focusId) consumeFocus(focusId);
  }, [focusReady, focusId]);

  /* ------------------------------------------------------------ fit saved / search results once */

  const fitted = useRef<string | null>(null);
  const fitKey = savedMode ? "saved" : searching ? `q:${context.query}` : null;
  useEffect(() => {
    if (fitKey === null) {
      fitted.current = null;
      return;
    }
    if (engineState !== "ready" || dataLoading || fitted.current === fitKey) return;
    fitted.current = fitKey;
    const b = boundsOf(events);
    if (b) engineRef.current?.fit(b, peekInset());
  }, [fitKey, engineState, dataLoading, events]);

  /* ------------------------------------------------------------ locate */

  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [locationReason, setLocationReason] = useState<LocationReason>("locate");
  const pendingLocate = useRef(false);

  const openLocation = (reason: LocationReason) => {
    setLocationReason(reason);
    setSheet("location");
  };

  const locate = () => {
    if (origin?.source === "gps") {
      locatedRef.current = true;
      engineRef.current?.focus(origin.point, FOCUS_ZOOM, peekInset(), true);
    } else openLocation("locate");
  };

  // After the location sheet gives an origin for "locate", go there once it is known.
  useEffect(() => {
    if (!pendingLocate.current || !origin || engineState !== "ready") return;
    pendingLocate.current = false;
    if (origin.source === "gps") locatedRef.current = true;
    engineRef.current?.focus(origin.point, FOCUS_ZOOM, peekInset(), true);
  }, [origin, engineState]);

  // Location turned off: no camera that may sit on the old fix survives in session storage.
  const lastStatus = useRef(location.status);
  useEffect(() => {
    const was = lastStatus.current;
    lastStatus.current = location.status;
    if (was === "on" && location.status === "off") {
      cameraRef.current = null;
      locatedRef.current = false;
      writeMapSession({ camera: null, ...persisted.current });
    }
  }, [location.status]);

  const walkOn = context.filters.includes("walk");
  const walkActive = walkOn && origin !== null;
  // The walk threshold chosen in the filter sheet while there was no origin; null = keep the current one.
  const [walkAsk, setWalkAsk] = useState<WalkThreshold | null>(null);
  const onWalkChip = () => {
    if (origin) changeFilters(toggleFilter(context, "walk"));
    else {
      setWalkAsk(null);
      openLocation("walk");
    }
  };
  const chooseWalk = (minutes: WalkThreshold | null) => {
    if (minutes !== null && !origin) {
      setWalkAsk(minutes);
      openLocation("walk");
    } else changeFilters(withWalk(context, minutes));
  };
  const onLocationReady = () => {
    // Idempotent: a second report (double tap) finds the filter already on and writes nothing.
    if (locationReason === "walk") changeFilters(withWalk(context, walkAsk ?? context.walkThreshold));
    if (locationReason !== "locate") return;
    // The origin usually exists already when the sheet reports ready, so the effect above (keyed
    // on origin) would not run again: go there now, or once the engine is ready.
    const now = originState.get().origin;
    if (now && engineRef.current && engineState === "ready") {
      if (now.source === "gps") locatedRef.current = true;
      engineRef.current.focus(now.point, FOCUS_ZOOM, peekInset(), true);
    } else pendingLocate.current = true;
  };

  /* ------------------------------------------------------------ search field */

  const [searchOpen, setSearchOpen] = useState(context.query !== "");
  const [draft, setDraft] = useState(context.query);
  // The query changed elsewhere (a search on Discover, then the Map tab): show it in the field.
  // Typing here writes the same query, so a draft that already says it (spaces aside) is kept.
  const [syncedQuery, setSyncedQuery] = useState(context.query);
  if (active && syncedQuery !== context.query) {
    setSyncedQuery(context.query);
    if (parseQuery(draft) !== context.query) {
      setDraft(context.query);
      setSearchOpen(context.query !== "");
    }
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);

  const setQuery = (value: string) => {
    setDraft(value);
    // Searching leaves the saved view: the field searches everything.
    write(withQuery(context, value), value.trim() ? false : mapParams.saved);
  };

  const openSearch = () => {
    flushSync(() => setSearchOpen(true)); // in the tap, so iOS raises the keyboard
    inputRef.current?.focus();
  };

  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    requestAnimationFrame(() => searchButtonRef.current?.focus());
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    }
  };

  /* ------------------------------------------------------------ sheet and list */

  const countId = useId();
  const countRef = useRef<HTMLHeadingElement>(null);
  const [listLimit, setListLimit] = useState(LIST_PAGE);

  const changeDetent = (d: Detent) => {
    setDetent(d);
    if (d !== "expanded") setListLimit(LIST_PAGE);
  };

  const openList = () => {
    changeDetent("expanded");
    requestAnimationFrame(() => countRef.current?.focus({ preventScroll: true }));
  };

  const phrase = HORIZON_PHRASE[context.horizon];
  const filtered = hasFilters(context);
  const showError = !savedMode && !searching && candidates.state === "error" && rankedItems === null;

  let countText: string;
  let subText: string;
  if (savedMode) {
    countText = dataLoading ? "Loading saved events…" : `${plural(visible.length, "saved event")} in view`;
    subText = unplotted > 0 ? `${plural(unplotted, "save")} without a place aren’t shown` : "Upcoming saves";
  } else if (searching) {
    countText =
      search.state === "loading"
        ? `Searching for “${context.query}”…`
        : search.state === "error"
          ? search.offline
            ? "Search needs a connection"
            : "Search isn’t working right now"
          : `${plural(visible.length, "result")} for “${context.query}”`;
    subText = unplotted > 0 ? `${plural(unplotted, "result")} without a place aren’t shown` : "Results with a place";
  } else if (showError) {
    countText = "Couldn’t load events";
    subText = candidates.offline ? `You’re offline, with no saved copy of ${phrase}` : "Something went wrong";
  } else {
    countText = dataLoading ? "Loading events…" : `${plural(visible.length, "thing")} ${phrase}`;
    subText =
      origin?.source === "start"
        ? `Walk times from ${origin.label}`
        : location.status === "outside" && !origin
          ? "Browsing Toronto"
          : filtered
            ? "With your filters, in this part of the map"
            : "In this part of the map";
  }

  const href = (e: MapEvent) => (contextQuery ? `${eventPath(e.id, e.slug)}?${contextQuery}` : eventPath(e.id, e.slug));
  const walkOf = (e: MapEvent) => walkFrom(origin, e);
  const toggleSave = useCallback(
    (snapshot: Parameters<typeof saves.toggle>[0]) => {
      const e = byId.get(snapshot.id);
      void saves.toggle(snapshot, e ? fieldsOf(e) : undefined);
    },
    [saves, byId, fieldsOf],
  );

  const header = (
    <>
      <div className={styles.headerText}>
        <h2 ref={countRef} id={countId} tabIndex={-1} className={styles.count} key={countText}>
          {countText}
        </h2>
        <span className={styles.sub}>{subText}</span>
      </div>
      {showError ? (
        <Button variant="secondary" onClick={candidates.retry}>
          Try again
        </Button>
      ) : (
        <Button variant="quiet" aria-label="List view" aria-expanded={shownDetent === "expanded"} onClick={openList}>
          List
        </Button>
      )}
    </>
  );

  const shownRows = shownDetent === "expanded" ? visible.slice(0, listLimit) : [];
  const list = (
    <ul className={content.list} aria-labelledby={countId} data-testid="map-list">
      {shownRows.map((e) => (
        <li key={e.id}>
          <MapListRow
            event={e}
            href={href(e)}
            now={now}
            horizon={context.horizon}
            walk={walkOf(e)}
            saved={saves.isSaved(e.id)}
            onToggleSave={toggleSave}
          />
        </li>
      ))}
      {shownDetent === "expanded" && visible.length > listLimit ? (
        <li className={content.listNote}>
          <Button variant="secondary" onClick={() => setListLimit((n) => n + LIST_PAGE)}>
            Show {Math.min(LIST_PAGE, visible.length - listLimit)} more
          </Button>
        </li>
      ) : null}
      {shownDetent === "expanded" && !dataLoading && visible.length === 0 ? (
        <li className={content.listNote}>
          {events.length > 0
            ? "Nothing in this part of the map. Zoom out or move the map."
            : searching
              ? "No matches with a place on the map."
              : savedMode
                ? "No upcoming saves with a place to show."
                : filtered
                  ? `Nothing ${phrase} with these filters.`
                  : `Nothing listed ${phrase}.`}
          {filtered && !savedMode ? (
            <>
              {" "}
              <Button variant="quiet" onClick={() => changeFilters(clearFilters(context))}>
                Clear filters
              </Button>
            </>
          ) : null}
        </li>
      ) : null}
      {shownDetent === "expanded" ? (
      <li className={content.credit}>
        Map: <a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a>{" "}
        Data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>
      </li>
      ) : null}
    </ul>
  );

  const carouselView =
    carouselEvents.length > 0 ? (
      <MapCarousel
        ids={carouselEvents.map((e) => e.id)}
        scrollTo={scrollTo}
        onSettle={onSettle}
        reducedMotion={reducedMotion}
        renderCard={(id) => {
          const e = byId.get(id);
          return e ? (
            <MapPreviewCard
              event={e}
              href={href(e)}
              now={now}
              horizon={context.horizon}
              walk={walkOf(e)}
              saved={saves.isSaved(e.id)}
              onToggleSave={toggleSave}
              selected={e.id === selectedId}
            />
          ) : null;
        }}
      />
    ) : (
      <ul className={content.carousel} aria-hidden="true">
        <li>
          <MapCardSkeleton />
        </li>
      </ul>
    );

  /* ------------------------------------------------------------ pickers */

  const pool = useMemo(() => {
    if (sheet !== "filters" && sheet !== "neighbourhood") return [];
    if (!data || expired) return [];
    const windowEnd = Date.parse(data.window.end);
    return data.candidates.filter((c) => !summary.dismissed.has(c.id) && nextSlot(c, now, windowEnd) !== null);
  }, [sheet, data, expired, summary.dismissed, now]);

  const price = priceChoice(context);
  const sheetFilters = sheetFilterCount(context, origin !== null);

  /* ------------------------------------------------------------ render */

  return (
    <div ref={screenRef} className={styles.screen} data-detent={shownDetent} data-testid="map-screen" data-map-live={active || undefined}>
      <h1 className="visually-hidden">Map</h1>
      <p className="visually-hidden">
        The map shows the same events as the list. Use List view to browse them.
      </p>
      <div
          ref={containerRef}
          className={styles.canvas}
          data-testid="map-canvas"
          data-engine={engineState}
          // The settled view the list is built from (west,south,east,north), for tests to wait on.
          data-bounds={bounds ? [bounds.west, bounds.south, bounds.east, bounds.north].map((n) => n.toFixed(5)).join(",") : undefined}
        />
      {/* Pixel heights of the Card and Peek detents, for camera offsets. */}
      <span ref={cardProbe} className={content.probe} style={{ height: "var(--map-card)" }} aria-hidden="true" />
      <span ref={peekProbe} className={content.probe} style={{ height: "var(--map-peek)" }} aria-hidden="true" />

      {/* Bottom right, riding just above the sheet's top edge and the map credit (it follows the
          sheet's detent and drag; hidden at Expanded, where the list covers the map). */}
      <div className={styles.locate}>
        <CircleButton icon="locate" label="Show my location" glass onClick={locate} aria-haspopup={origin?.source === "gps" ? undefined : "dialog"} />
      </div>
      <div className={`column ${styles.controls}`} data-testid="map-controls">
        <div className={styles.searchRow}>
          {searchOpen ? (
            <form
              role="search"
              className={`glass ${styles.searchPill}`}
              onSubmit={(e) => {
                e.preventDefault();
                inputRef.current?.blur();
              }}
            >
              <Icon name="search" size={20} />
              <label htmlFor="map-search" className="visually-hidden">
                Search events on the map
              </label>
              <input
                ref={inputRef}
                id="map-search"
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
              <button type="button" className={styles.clearSearch} aria-label="Close search" onClick={closeSearch}>
                <Icon name="close" size={16} />
              </button>
            </form>
          ) : (
            <button ref={searchButtonRef} type="button" className={`glass ${styles.searchPill}`} onClick={openSearch}>
              <Icon name="search" size={20} />
              <span>Search Toronto…</span>
            </button>
          )}
        </div>
        <div role="group" aria-label="Filters" className={styles.chips}>
          {savedMode ? (
            <Chip active aria-label="Showing saved events. Show all events" onClick={() => write(context, false)}>
              Saved
              <Icon name="close" size={16} />
            </Chip>
          ) : null}
          <Chip active={context.horizon !== "today"} aria-haspopup="dialog" aria-label={`When: ${HORIZON_LABELS[context.horizon]}`} onClick={() => setSheet("horizon")}>
            {HORIZON_LABELS[context.horizon]}
            <Icon name="chevron-down" size={16} />
          </Chip>
          <Chip pressed={price === "free"} onClick={() => changeFilters(withPrice(context, price === "free" ? "any" : "free"))}>
            Free
          </Chip>
          <Chip pressed={walkActive} aria-haspopup={origin ? undefined : "dialog"} onClick={onWalkChip}>
            Near me
          </Chip>
          <MoreFiltersChip count={sheetFilters} onClick={() => setSheet("filters")} />
        </div>
        {engineState === "failed" ? (
          <p className={styles.note} role="status" data-testid="map-note">
            The map can’t load here. List view still works.
          </p>
        ) : tilesFailed ? (
          <p className={styles.note} role="status" data-testid="map-note">
            Map tiles need a connection
          </p>
        ) : null}
      </div>

      <MapSheet
        detent={shownDetent}
        allowed={allowed}
        onDetent={changeDetent}
        screenRef={screenRef}
        header={header}
        list={list}
        carousel={carouselView}
      />

      <HorizonSheet
        open={sheet === "horizon"}
        onClose={() => setSheet(null)}
        value={context.horizon}
        onChange={(horizon) => write({ ...context, horizon })}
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
        counts={countCategories(pool, filters, originPoint)}
        onCategories={(categories) => changeFilters(withCategories(context, categories))}
        neighbourhood={context.neighbourhood}
        onNeighbourhood={() => setSheet("neighbourhood")}
        active={sheetFilters}
        onClear={() => changeFilters(clearFilters(context))}
      />
      <NeighbourhoodSheet
        open={sheet === "neighbourhood"}
        onClose={() => setSheet(null)}
        selected={context.neighbourhood}
        options={countNeighbourhoods(pool, filters, originPoint)}
        onChange={(n) => changeFilters(withNeighbourhood(context, n))}
      />
      <LocationSheet
        open={sheet === "location"}
        onClose={() => setSheet(null)}
        reason={locationReason}
        onReady={onLocationReady}
      />
    </div>
  );
}
