import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationStatus } from "./origin-core";

/*
 * Location privacy and flow (MAP_AND_LOCATION §2, PRIVACY): one coarsened fix per tap, memory only;
 * IndexedDB holds only "location.enabled" and "location.startFrom"; denied/outside states; a
 * silent fix only when the permission is already granted; Delete everything drops the fix.
 */

type Fix = { lat: number; lng: number } | { code: 1 | 2 | 3 };

let loaded: Array<{ resetDbForTests(): void }> = [];

/** A fake navigator: getCurrentPosition answers with `fix`; the Permissions API with `permission`. */
function stubNavigator(fix: Fix, permission: PermissionState = "prompt") {
type GetPosition = (
    ok: (p: { coords: { latitude: number; longitude: number } }) => void,
    err: (e: { code: number }) => void,
    options?: PositionOptions,
  ) => void;
  const getCurrentPosition = vi.fn<GetPosition>((ok, err) => {
    queueMicrotask(() => ("code" in fix ? err({ code: fix.code }) : ok({ coords: { latitude: fix.lat, longitude: fix.lng } })));
  });
  const watchPosition = vi.fn();
  const query = vi.fn(async () => ({ state: permission }));
  vi.stubGlobal("navigator", { geolocation: { getCurrentPosition, watchPosition }, permissions: { query } });
  return { getCurrentPosition, watchPosition, query };
}

/** Fresh module instances against the same IndexedDB, like reopening the app. */
async function open() {
  vi.resetModules();
  const idb = await import("@/lib/store/idb");
  const core = await import("./origin-core");
  const settings = await import("@/lib/store/settings-core");
  loaded.push(idb);
  return { idb, core, settings };
}

/** Everything in every store, for "what is on disk" checks. */
async function dump(idb: Awaited<ReturnType<typeof open>>["idb"]) {
  const db = await idb.getDb();
  const out: Record<string, Array<[IDBValidKey, unknown]>> = {};
  for (const store of idb.STORES) out[store] = await db.entries(store);
  return out;
}

const KENSINGTON_GPS = { lat: 43.6547891, lng: -79.4005123 };
const HAMILTON = { lat: 43.2557, lng: -79.8711 };

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  for (const m of loaded) m.resetDbForTests();
  loaded = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("requestLocation", () => {
  it("takes one fix, coarsens it to 3 decimals and keeps it in memory only", async () => {
    const nav = stubNavigator(KENSINGTON_GPS);
    const { idb, core } = await open();
    await core.requestLocation();

    const state = core.originState.get();
    expect(state.status).toBe("on");
    expect(state.origin).toEqual({ source: "gps", point: { lat: 43.655, lng: -79.401 }, label: "you", key: "gps:43.655,-79.401" });
    expect(nav.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(nav.getCurrentPosition.mock.calls[0]![2]).toMatchObject({ enableHighAccuracy: false });
    expect(nav.watchPosition).not.toHaveBeenCalled();

    // On disk: only the on/off flag. No coordinate, raw or coarsened, anywhere.
    const disk = await dump(idb);
    expect(disk.settings).toEqual([["location.enabled", true]]);
    const text = JSON.stringify(disk);
    expect(text).not.toMatch(/43\.65|79\.40|43\.655|79\.401/);
  });

  it("denied: status denied, no origin, and enabled is stored as false", async () => {
    stubNavigator({ code: 1 });
    const { idb, core } = await open();
    await core.requestLocation();
    expect(core.originState.get()).toMatchObject({ status: "denied", origin: null });
    expect((await dump(idb)).settings).toEqual([["location.enabled", false]]);
  });

  it("unavailable (timeout or no fix): status unavailable, no origin", async () => {
    stubNavigator({ code: 3 });
    const { core } = await open();
    await core.requestLocation();
    expect(core.originState.get()).toMatchObject({ status: "unavailable", origin: null });
  });

  it("more than 30 km from downtown: outside, no gps origin; a start point still works", async () => {
    stubNavigator(HAMILTON);
    const { core } = await open();
    await core.requestLocation();
    expect(core.originState.get()).toMatchObject({ status: "outside", origin: null });
    await core.setStartFrom("union");
    expect(core.originState.get().status).toBe("outside");
    expect(core.originState.get().origin).toMatchObject({ source: "start", label: "Union Station", key: "start:union" });
  });

  it("a fix that lands after Turn off location is dropped", async () => {
    let land: (() => void) | null = null;
    const getCurrentPosition = vi.fn((ok: (p: { coords: { latitude: number; longitude: number } }) => void) => {
      land = () => ok({ coords: { latitude: KENSINGTON_GPS.lat, longitude: KENSINGTON_GPS.lng } });
    });
    vi.stubGlobal("navigator", {
      geolocation: { getCurrentPosition, watchPosition: vi.fn() },
      permissions: { query: vi.fn(async () => ({ state: "prompt" })) },
    });
    const { core } = await open();
    const pending = core.requestLocation();
    await vi.waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(1));
    await core.turnLocationOff();
    land!();
    await pending;
    expect(core.originState.get()).toMatchObject({ status: "off", origin: null });
  });

  it("a later settings change (another tab, Reset) doesn't re-take the fix or forget 'outside'", async () => {
    const nav = stubNavigator(HAMILTON, "granted");
    const { idb, core } = await open();
    await core.requestLocation();
    idb.announce(["settings"], true);
    await core.loadOrigin();
    expect(nav.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(core.originState.get().status).toBe("outside");
  });
});

describe("start from", () => {
  it("stores only the start point's id, and the GPS fix wins over it while on", async () => {
    stubNavigator(KENSINGTON_GPS);
    const { idb, core } = await open();
    await core.setStartFrom("095"); // Annex
    expect(core.originState.get().origin).toEqual({ source: "start", point: { lat: 43.6723, lng: -79.4047 }, label: "Annex", key: "start:095" });
    expect((await dump(idb)).settings).toEqual([["location.startFrom", "095"]]);

    await core.requestLocation();
    expect(core.originState.get().origin?.source).toBe("gps");
    await core.turnLocationOff();
    expect(core.originState.get()).toMatchObject({ status: "off", origin: { source: "start", label: "Annex" } });

    await core.setStartFrom("not-a-place");
    expect(core.originState.get().startFrom?.id).toBe("095");
    await core.setStartFrom(null);
    expect(core.originState.get().origin).toBeNull();
    expect((await dump(idb)).settings).toEqual([["location.enabled", false]]);
  });
});

describe("a later session", () => {
  async function enabledEarlier() {
    stubNavigator(KENSINGTON_GPS);
    const first = await open();
    await first.core.requestLocation();
    first.idb.resetDbForTests();
  }

  it("takes a silent fix only when the permission is already granted", async () => {
    await enabledEarlier();
    const prompt = stubNavigator(KENSINGTON_GPS, "prompt");
    const a = await open();
    await a.core.loadOrigin();
    expect(a.core.originState.get()).toMatchObject({ ready: true, status: "off", origin: null });
    expect(prompt.getCurrentPosition).not.toHaveBeenCalled();

    const granted = stubNavigator(KENSINGTON_GPS, "granted");
    const b = await open();
    const seen: Array<{ ready: boolean; status: LocationStatus }> = [];
    b.core.originState.subscribe(() => seen.push({ ready: b.core.originState.get().ready, status: b.core.originState.get().status }));
    await b.core.loadOrigin();
    expect(granted.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(b.core.originState.get()).toMatchObject({ status: "on", origin: { source: "gps", point: { lat: 43.655, lng: -79.401 } } });
    // The first ready state already says a fix is coming: nothing ranks as "off" and then reshuffles.
    expect(seen[0]).toEqual({ ready: true, status: "locating" });
    expect(seen.some((s) => s.status === "off")).toBe(false);
  });

  it("Turn off location during the silent fix is immediate, and the late fix is dropped", async () => {
    await enabledEarlier();
    let land: (() => void) | null = null;
    const getCurrentPosition = vi.fn((ok: (p: { coords: { latitude: number; longitude: number } }) => void) => {
      land = () => ok({ coords: { latitude: KENSINGTON_GPS.lat, longitude: KENSINGTON_GPS.lng } });
    });
    vi.stubGlobal("navigator", {
      geolocation: { getCurrentPosition, watchPosition: vi.fn() },
      permissions: { query: vi.fn(async () => ({ state: "granted" })) },
    });
    const { core } = await open();
    const loading = core.loadOrigin();
    await vi.waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(1));
    const off = core.turnLocationOff();
    // Before the fix lands: already off (the switch doesn't wait up to 10 s for the browser).
    expect(core.originState.get()).toMatchObject({ status: "off", origin: null });
    land!();
    await loading;
    await off;
    expect(core.originState.get()).toMatchObject({ status: "off", origin: null });
  });

  it("starts with nothing when location was never turned on, even if granted", async () => {
    const nav = stubNavigator(KENSINGTON_GPS, "granted");
    const { core } = await open();
    await core.loadOrigin();
    expect(core.originState.get()).toMatchObject({ ready: true, status: "off", origin: null });
    expect(nav.getCurrentPosition).not.toHaveBeenCalled();
  });
});

describe("Delete everything", () => {
  it("drops the in-memory fix and the start point", async () => {
    stubNavigator(KENSINGTON_GPS);
    const { idb, core, settings } = await open();
    await core.setStartFrom("095");
    await core.requestLocation();
    expect(core.originState.get().origin?.source).toBe("gps");

    await settings.deleteEverything();
    await vi.waitFor(() => expect(core.originState.get().origin).toBeNull());
    expect(core.originState.get().status).not.toBe("on");
    const disk = await dump(idb);
    expect((disk.settings ?? []).some(([k]) => String(k).startsWith("location."))).toBe(false);

    // The fix is gone from memory, not just hidden: if another tab turns location back on, this
    // one must not resurrect the old position (no permission granted, so no new fix either).
    const calls = (navigator.geolocation.getCurrentPosition as ReturnType<typeof vi.fn>).mock.calls.length;
    await (await idb.getDb()).put("settings", "location.enabled", true);
    idb.announce(["settings"], true); // starts a reload; loadOrigin() returns that reload
    await core.loadOrigin();
    expect(core.originState.get().origin).toBeNull();
    expect(core.originState.get().status).toBe("off");
    expect((navigator.geolocation.getCurrentPosition as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
  });
});
