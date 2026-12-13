import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedEvent, SignalEvent, Slot } from "@/lib/contracts";
import type { SaveSignalFields, SaveSnapshot } from "./saves-core";

/** A fresh copy of every store module, as a new page (or tab) would load them. */
async function freshModules() {
  const idb = await import("./idb");
  const settings = await import("./settings-core");
  const signals = await import("./signals-core");
  const saves = await import("./saves-core");
  loaded.push(idb);
  return { idb, settings, signals, saves };
}
let loaded: Array<{ resetDbForTests(): void }> = [];

/** Load a new module instance against the same IndexedDB, like reopening the app. */
async function reopen() {
  vi.resetModules();
  return freshModules();
}

const DAY = 24 * 60 * 60 * 1000;
const slot = (start: string): Slot => ({ start, end: null, allDay: false });

function snapshot(id: string, extra: Partial<SaveSnapshot> = {}): SaveSnapshot {
  return {
    id,
    slug: `event-${id}`,
    title: `Event ${id}`,
    category: "music-nightlife",
    venue: "Massey Hall",
    neighbourhood: "Downtown",
    next: slot("2026-12-05T00:00:00Z"),
    price: { status: "free", min: null, max: null, currency: null },
    ...extra,
  };
}

function signal(type: SignalEvent["type"], at: number, eventId: string | null = "e1"): SignalEvent {
  return { type, at, eventId, category: "family", venue: null };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.resetModules();
});

afterEach(() => {
  for (const m of loaded) m.resetDbForTests();
  loaded = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saves", () => {
  it("round-trips a save, keeps only SavedEvent fields, and persists across a fresh module", async () => {
    const { saves, signals } = await freshModules();
    const withExtra = { ...snapshot("a"), description: "not kept" } as SaveSnapshot;
    expect(await saves.toggle(withExtra)).toBe(true);
    expect(saves.isSaved("a")).toBe(true);
    const saved = saves.savesState.get().saved[0] as SavedEvent;
    expect(saved).toMatchObject({ id: "a", status: null, checkedAt: null });
    expect(saved).not.toHaveProperty("description");
    await signals.flushSignals();

    const next = await reopen();
    await next.saves.loadSaves();
    expect(next.saves.savesState.get()).toMatchObject({ ready: true, saved: [saved] });
    expect(await next.saves.toggle(snapshot("a"))).toBe(false);
    expect(next.saves.isSaved("a")).toBe(false);
    await next.signals.flushSignals();
    expect(next.signals.signalLog.get().log.map((s) => s.type)).toEqual(["save", "unsave"]);

    const third = await reopen();
    await third.saves.loadSaves();
    expect(third.saves.savesState.get().saved).toEqual([]);
  });

  it("remove returns the save; restore puts it back and retracts the unsave signal", async () => {
    const { saves, signals } = await freshModules();
    await saves.toggle(snapshot("a"));
    const removed = await saves.remove("a");
    expect(removed?.id).toBe("a");
    expect(await saves.remove("a")).toBeNull();
    await saves.restore(removed as SavedEvent);
    await signals.flushSignals();
    expect(saves.savesState.get().saved).toEqual([removed]);
    expect(signals.signalLog.get().log.map((s) => s.type)).toEqual(["save"]);
  });

  it("propagates changes to another tab", async () => {
    const tabA = await freshModules();
    vi.resetModules();
    const tabB = await freshModules();
    await tabB.saves.loadSaves();
    await tabA.saves.toggle(snapshot("a"));
    await vi.waitFor(() => expect(tabB.saves.savesState.get().saved.map((s) => s.id)).toEqual(["a"]));
  });
});

describe("saves refresh", () => {
  it("maps status, changed next slot, missing ids and a null next", async () => {
    const { saves } = await freshModules();
    await saves.toggle(snapshot("a"));
    await saves.toggle(snapshot("b"));
    await saves.toggle(snapshot("c", { next: slot("2026-12-01T00:00:00Z") }));
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        events: [
          { id: "a", title: "Event a (moved)", status: "scheduled", next: slot("2026-12-06T01:00:00Z"), verifiedAt: null },
          { id: "c", title: "Event c", status: "cancelled", next: null, verifiedAt: null },
          { id: "zzz", title: "not saved", status: "scheduled", next: null, verifiedAt: null },
        ],
        missing: ["b"],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(await saves.refresh()).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/events/by-ids");
    expect(init.method).toBe("POST");
    expect((JSON.parse(init.body as string) as { ids: string[] }).ids.sort()).toEqual(["a", "b", "c"]);

    const byId = new Map(saves.savesState.get().saved.map((s) => [s.id, s]));
    expect(byId.get("a")).toMatchObject({ status: "scheduled", title: "Event a (moved)", next: slot("2026-12-06T01:00:00Z") });
    expect(byId.get("b")).toMatchObject({ status: "missing", next: slot("2026-12-05T00:00:00Z") });
    expect(byId.get("c")).toMatchObject({ status: "cancelled", next: slot("2026-12-01T00:00:00Z") });
    expect(byId.has("zzz")).toBe(false);
    for (const s of byId.values()) expect(typeof s.checkedAt).toBe("number");
    const lastRefresh = saves.savesState.get().lastRefresh;
    expect(typeof lastRefresh).toBe("number");

    const next = await reopen();
    await next.saves.loadSaves();
    expect(next.saves.savesState.get().lastRefresh).toBe(lastRefresh);
    expect(next.saves.savesState.get().saved.find((s) => s.id === "b")?.status).toBe("missing");
  });

  it("sends at most 200 ids per request", async () => {
    const { idb, saves } = await freshModules();
    const db = await idb.getDb();
    const many = Array.from({ length: 450 }, (_, i) => ({ ...snapshot(`id-${i}`), savedAt: i, status: null, checkedAt: null }));
    await db.putMany("saves", many.map((s) => [s.id, s] as const));
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const ids = (JSON.parse(init.body as string) as { ids: string[] }).ids;
        sizes.push(ids.length);
        return jsonResponse({ events: [], missing: ids });
      }),
    );
    expect(await saves.refresh()).toEqual({ ok: true });
    expect(sizes.sort((x, y) => y - x)).toEqual([200, 200, 50]);
    expect(saves.savesState.get().saved.every((s) => s.status === "missing")).toBe(true);
  });

  it("offline or failing: { ok: false } and nothing changes", async () => {
    const { saves } = await freshModules();
    await saves.toggle(snapshot("a"));
    const before = saves.savesState.get();

    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { onLine: false });
    expect(await saves.refresh()).toEqual({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubGlobal("navigator", { onLine: true });
    expect(await saves.refresh()).toEqual({ ok: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "x" }, 500)));
    expect(await saves.refresh()).toEqual({ ok: false });
    expect(saves.savesState.get()).toBe(before);
  });
});

describe("signals", () => {
  it("with personalisation off, records only dismiss and undismiss", async () => {
    const { settings, signals } = await freshModules();
    await settings.setPersonalisation(false);
    for (const type of ["impression", "view", "save", "search", "dismiss", "undismiss"] as const) {
      signals.recordSignal({ type, eventId: "e1", category: "family", venue: null });
    }
    await signals.flushSignals();
    expect(signals.signalLog.get().log.map((s) => s.type)).toEqual(["dismiss", "undismiss"]);

    // The setting persists, so a new page keeps the guard.
    const next = await reopen();
    next.signals.recordSignal({ type: "view", eventId: "e1", category: "family", venue: null });
    await next.signals.flushSignals();
    expect(next.signals.signalLog.get().log.map((s) => s.type)).toEqual(["dismiss", "undismiss"]);

    await next.settings.setPersonalisation(true);
    next.signals.recordSignal({ type: "view", eventId: "e1", category: "family", venue: null });
    await next.signals.flushSignals();
    expect(next.signals.signalLog.get().log.map((s) => s.type)).toEqual(["dismiss", "undismiss", "view"]);
  });

  it("prunes entries older than 180 days, in memory and on disk", async () => {
    const { idb } = await freshModules();
    const db = await idb.getDb();
    const now = Date.now();
    await db.add("signals", signal("view", now - 181 * DAY, "old"));
    await db.add("signals", signal("view", now - 179 * DAY, "kept"));
    await db.add("signals", signal("save", now - DAY, "recent"));

    const next = await reopen();
    await next.signals.loadSignals();
    expect(next.signals.signalLog.get().log.map((s) => s.eventId)).toEqual(["kept", "recent"]);
    expect((await (await next.idb.getDb()).getAll<SignalEvent>("signals")).map((s) => s.eventId)).toEqual(["kept", "recent"]);
  });

  it("caps the log at 5,000 entries, dropping the oldest", async () => {
    const { idb, signals } = await freshModules();
    const db = await idb.getDb();
    const now = Date.now();
    for (let i = 0; i < signals.SIGNAL_CAP; i += 1000) {
      await db.putMany(
        "signals",
        Array.from({ length: 1000 }, (_, j) => [i + j + 1, signal("impression", now - DAY + i + j, `e${i + j}`)] as const),
      );
    }
    const next = await reopen();
    for (const id of ["n1", "n2", "n3"]) next.signals.recordSignal({ type: "view", eventId: id, category: null, venue: null });
    await next.signals.flushSignals();
    const log = next.signals.signalLog.get().log;
    expect(log).toHaveLength(5000);
    expect(log[0]?.eventId).toBe("e3");
    expect(log.at(-1)?.eventId).toBe("n3");
    expect(await (await next.idb.getDb()).getAll("signals")).toHaveLength(5000);
  });

  it("never stores search text, or an event, venue or category on search and filter", async () => {
    const { idb, signals } = await freshModules();
    const leaky = { type: "search", eventId: "e1", category: "family", venue: "Library", query: "secret words" };
    signals.recordSignal(leaky as unknown as Omit<SignalEvent, "at">);
    signals.recordSignal({ type: "filter", eventId: "e2", category: "family", venue: "x" });
    signals.recordSignal({ type: "bogus" } as unknown as Omit<SignalEvent, "at">);
    await signals.flushSignals();
    const stored = await (await idb.getDb()).getAll<SignalEvent>("signals");
    expect(stored.map(({ type, eventId, category, venue }) => ({ type, eventId, category, venue }))).toEqual([
      { type: "search", eventId: null, category: null, venue: null },
      { type: "filter", eventId: null, category: null, venue: null },
    ]);
    expect(JSON.stringify(stored)).not.toContain("secret");
    expect(Object.keys(stored[0] as object).sort()).toEqual(["at", "category", "eventId", "type", "venue"]);
  });

  it("M6: keeps valid profile fields and the directions / map_select types, and a new page reloads them", async () => {
    const { signals } = await freshModules();
    signals.recordSignal({
      type: "directions",
      eventId: "e1",
      category: "music-nightlife",
      venue: "Massey Hall",
      subcategories: ["music", "jazz"],
      priceBand: "under25",
      timeBucket: "weekend-evening",
      neighbourhood: "Kensington-Chinatown",
      bucket: "familiar",
    });
    signals.recordSignal({ type: "map_select", eventId: "e2", category: "family", venue: null, priceBand: null, timeBucket: null, neighbourhood: null });
    await signals.flushSignals();

    const next = await reopen();
    await next.signals.loadSignals();
    const log = next.signals.signalLog.get().log;
    expect(log.map((e) => ({ ...e, at: 0 }))).toEqual([
      {
        at: 0,
        type: "directions",
        eventId: "e1",
        category: "music-nightlife",
        venue: "Massey Hall",
        subcategories: ["music", "jazz"],
        priceBand: "under25",
        timeBucket: "weekend-evening",
        neighbourhood: "Kensington-Chinatown",
        bucket: "familiar",
      },
      { at: 0, type: "map_select", eventId: "e2", category: "family", venue: null, priceBand: null, timeBucket: null, neighbourhood: null },
    ]);
  });

  it("M6: drops unknown values and bounds lists and lengths; search and filter never carry them", async () => {
    const { idb, signals } = await freshModules();
    const bad = {
      type: "view",
      eventId: "e1",
      category: "family",
      venue: null,
      subcategories: ["a", 7, "", "a", "b", "c", "d", "e", "f", "g", "x".repeat(100)],
      priceBand: "cheap",
      timeBucket: "noon",
      neighbourhood: "N".repeat(300),
      bucket: "favourite",
      lat: 43.65,
    };
    signals.recordSignal(bad as unknown as Omit<SignalEvent, "at">);
    signals.recordSignal({ type: "search", eventId: null, category: null, venue: null, subcategories: ["music"], neighbourhood: "Annex", bucket: "wildcard" });
    await signals.flushSignals();
    const [view, search] = await (await idb.getDb()).getAll<SignalEvent>("signals");
    expect(view).toMatchObject({ subcategories: ["a", "b", "c", "d", "e", "f"], neighbourhood: "N".repeat(100) });
    expect(Object.keys(view as object).sort()).toEqual(["at", "category", "eventId", "neighbourhood", "subcategories", "type", "venue"]);
    expect(Object.keys(search as object).sort()).toEqual(["at", "category", "eventId", "type", "venue"]);
  });

  it("M7: keeps vocabulary topics (≤ 3, deduplicated) and known setting / social; drops the rest", async () => {
    const { idb, signals } = await freshModules();
    const base = { type: "save", eventId: "e1", category: "family", venue: null } as const;
    signals.recordSignal({ ...base, topics: ["storytime", "storytime", "religion", "film", "theatre", "comedy"], setting: "indoor", social: "solo-friendly" } as unknown as Omit<SignalEvent, "at">);
    signals.recordSignal({ ...base, eventId: "e2", topics: ["religion", 3], setting: "rooftop", social: "loud" } as unknown as Omit<SignalEvent, "at">);
    signals.recordSignal({ ...base, eventId: "e3", topics: "film", setting: null, social: null } as unknown as Omit<SignalEvent, "at">);
    signals.recordSignal({ type: "filter", eventId: null, category: null, venue: null, topics: ["film"], setting: "indoor", social: "social" });
    await signals.flushSignals();
    const [ok, bad, nulls, filter] = await (await idb.getDb()).getAll<SignalEvent>("signals");
    expect(ok).toMatchObject({ topics: ["storytime", "film", "theatre"], setting: "indoor", social: "solo-friendly" });
    expect(Object.keys(bad as object).sort()).toEqual(["at", "category", "eventId", "type", "venue"]);
    expect(nulls).toMatchObject({ setting: null, social: null });
    expect(nulls).not.toHaveProperty("topics");
    expect(Object.keys(filter as object).sort()).toEqual(["at", "category", "eventId", "type", "venue"]);
  });
});

describe("M6 save signals", () => {
  const fields: SaveSignalFields = { subcategories: ["music"], priceBand: "free", timeBucket: "weekday-evening", neighbourhood: "Downtown", bucket: "adjacent" };

  it("a save carries the card's fields; an unsave from the Saved list mirrors them without the bucket", async () => {
    const { saves, signals } = await freshModules();
    await saves.toggle(snapshot("a"), fields);
    await saves.remove("a");
    await signals.flushSignals();
    const [save, unsave] = signals.signalLog.get().log;
    expect(save).toMatchObject({ type: "save", ...fields });
    expect(unsave).toMatchObject({ type: "unsave", subcategories: ["music"], priceBand: "free", timeBucket: "weekday-evening", neighbourhood: "Downtown" });
    expect(unsave).not.toHaveProperty("bucket");
  });

  it("without a card, a save states only what its saved copy holds", async () => {
    const { saves, signals } = await freshModules();
    await saves.toggle(snapshot("b", { neighbourhood: "Annex", price: { status: "paid", min: 20, max: 20, currency: "CAD" } }));
    await signals.flushSignals();
    expect(signals.signalLog.get().log[0]).toMatchObject({ type: "save", subcategories: [], priceBand: "under25", neighbourhood: "Annex" });
  });
});

describe("privacy controls", () => {
  async function seedEverything() {
    const mods = await freshModules();
    await mods.settings.loadSettings();
    await mods.saves.toggle(snapshot("a"));
    mods.signals.recordSignal({ type: "view", eventId: "a", category: "family", venue: null });
    await mods.signals.flushSignals();
    const db = await mods.idb.getDb();
    await db.put("snapshots", "candidates:today", { storedAt: 1, response: {} });
    const salt = await db.get<string>("settings", "deviceSalt");
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    return { ...mods, db, salt };
  }

  it("Reset personalisation wipes signals only; saves and settings stay", async () => {
    const { settings, signals, saves, db, salt } = await seedEverything();
    await settings.resetPersonalisation();
    await signals.flushSignals();
    expect(signals.signalLog.get().log).toEqual([]);
    expect(await db.getAll("signals")).toEqual([]);
    expect((await db.getAll<SavedEvent>("saves")).map((s) => s.id)).toEqual(["a"]);
    expect(saves.savesState.get().saved.map((s) => s.id)).toEqual(["a"]);
    expect(await db.get("settings", "deviceSalt")).toBe(salt);
    expect(await db.get("snapshots", "candidates:today")).toBeDefined();
  });

  it("Reset personalisation also drops the Surprise set and forgets what it showed", async () => {
    const { settings } = await seedEverything();
    const surprise = await import("@/lib/client/surprise-session");
    const removed: string[] = [];
    vi.stubGlobal("sessionStorage", { removeItem: (key: string) => removed.push(key), getItem: () => null, setItem: () => {} });
    const before = surprise.surpriseResets.get();
    let notified = 0;
    surprise.surpriseResets.subscribe(() => (notified += 1));
    await settings.resetPersonalisation();
    expect(surprise.surpriseResets.get()).toBe(before + 1); // a set dealt before this is redrawn on the next open
    expect(notified).toBe(1);
    expect(removed).toContain(surprise.SURPRISE_SHOWN_KEY);
  });

  it("Delete everything wipes saves, signals, settings, snapshots, Cache Storage and sessionStorage", async () => {
    const { settings, signals, saves, db, salt } = await seedEverything();
    await settings.setPersonalisation(false);
    const deleted: string[] = [];
    const steps: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => ["afield-pages-x", "afield-runtime-x"],
      delete: async (name: string) => steps.push(`delete ${name}`) > 0 && deleted.push(name) > 0,
    });
    vi.stubGlobal("navigator", {
      onLine: true,
      serviceWorker: { getRegistrations: async () => [{ unregister: async () => steps.push("unregister") > 0 }] },
    });
    const clearSession = vi.fn();
    vi.stubGlobal("sessionStorage", { clear: clearSession });

    await settings.deleteEverything();
    await signals.flushSignals();
    await vi.waitFor(() => expect(saves.savesState.get().saved).toEqual([]));
    expect(await db.getAll("saves")).toEqual([]);
    expect(await db.getAll("signals")).toEqual([]);
    expect(await db.get("snapshots", "candidates:today")).toBeUndefined();
    expect(signals.signalLog.get().log).toEqual([]);
    expect(settings.getPrivacy().personalisation).toBe(true);
    expect(await db.get("settings", "deviceSalt")).not.toBe(salt);
    expect(deleted).toEqual(["afield-pages-x", "afield-runtime-x"]);
    // The worker goes first, so it can't write a new cache entry after the wipe.
    expect(steps).toEqual(["unregister", "delete afield-pages-x", "delete afield-runtime-x"]);
    expect(clearSession).toHaveBeenCalledTimes(1);
  });
});

describe("idb fallback", () => {
  it("runs on memory and says so when IndexedDB is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const { idb, saves } = await freshModules();
    expect((await idb.getDb()).available).toBe(false);
    expect(await saves.toggle(snapshot("a"))).toBe(true);
    expect(saves.isSaved("a")).toBe(true);
  });
});
