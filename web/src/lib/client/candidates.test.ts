import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CandidatesResponse } from "@/lib/contracts";

const HOUR = 60 * 60 * 1000;
let loaded: Array<{ resetDbForTests(): void }> = [];

async function fresh() {
  vi.resetModules();
  const idb = await import("@/lib/store/idb");
  loaded.push(idb);
  return { idb, core: await import("./candidates-core") };
}

function payload(generatedAt: number, endsIn = 12 * HOUR, ids = ["a", "b"]): CandidatesResponse {
  return {
    window: {
      horizon: "today",
      start: new Date(generatedAt).toISOString(),
      end: new Date(Date.now() + endsIn).toISOString(),
    },
    generatedAt: new Date(generatedAt).toISOString(),
    dataAsOf: null,
    candidates: ids.map((id) => ({ id }) as unknown as CandidatesResponse["candidates"][number]),
  };
}

function ok(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", ...headers } });
}
const networkDown = () =>
  vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  for (const m of loaded) m.resetDbForTests();
  loaded = [];
  vi.unstubAllGlobals();
});

describe("candidates", () => {
  it("stores the last good response and serves it, marked fromCache, when the fetch fails", async () => {
    const good = payload(Date.now() - HOUR);
    vi.stubGlobal("fetch", vi.fn(async () => ok(good)));
    const first = await fresh();
    await first.core.loadCandidates("today");
    expect(first.core.candidatesStore.get().today).toMatchObject({ data: good, state: "ready", fromCache: false });

    // A new page load with the network down.
    vi.stubGlobal("fetch", networkDown());
    const second = await fresh();
    await second.core.loadCandidates("today");
    expect(second.core.candidatesStore.get().today).toMatchObject({ data: good, state: "ready", fromCache: true });
  });

  it("offline: skips the network and serves the snapshot", async () => {
    const good = payload(Date.now());
    vi.stubGlobal("fetch", vi.fn(async () => ok(good)));
    await (await fresh()).core.loadCandidates("today");

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { onLine: false });
    const { core } = await fresh();
    await core.loadCandidates("today");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(core.candidatesStore.get().today).toMatchObject({ data: good, fromCache: true });
  });

  it("errors when there is nothing to fall back on; an ended snapshot comes back as an error to describe", async () => {
    vi.stubGlobal("fetch", networkDown());
    const empty = await fresh();
    await empty.core.loadCandidates("today");
    expect(empty.core.candidatesStore.get().today).toMatchObject({ data: null, state: "error" });

    const db = await empty.idb.getDb();
    const old = payload(Date.now() - 30 * HOUR, -HOUR);
    await db.put("snapshots", "candidates:today", { storedAt: 0, response: old });
    const ended = await fresh();
    await ended.core.loadCandidates("today");
    // Never "ready": the hook reports it as expired so the UI says the listings have ended.
    expect(ended.core.candidatesStore.get().today).toMatchObject({ data: old, state: "error", fromCache: true });
  });

  it("never blanks what is shown when a refresh fails", async () => {
    const shown = payload(Date.now());
    vi.stubGlobal("fetch", vi.fn(async () => ok(shown)));
    const { core } = await fresh();
    await core.loadCandidates("today");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 503 })));
    await core.loadCandidates("today", { force: true });
    expect(core.candidatesStore.get().today).toMatchObject({ data: shown, state: "ready", fromCache: true });
  });

  it("reuses a fetch for 5 minutes unless forced, and dedupes concurrent loads", async () => {
    const fetchMock = vi.fn(async () => ok(payload(Date.now())));
    vi.stubGlobal("fetch", fetchMock);
    const { core } = await fresh();
    await Promise.all([core.loadCandidates("today"), core.loadCandidates("today")]);
    await core.loadCandidates("today");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await core.loadCandidates("today", { force: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]).toEqual(["/api/candidates?h=today", expect.anything()]);
  });

  it("treats a response the service worker served from its cache as cached", async () => {
    const older = payload(Date.now() - 2 * HOUR, 12 * HOUR, ["sw"]);
    vi.stubGlobal("fetch", vi.fn(async () => ok(older, { "x-afield-from-cache": "1" })));
    const { core } = await fresh();
    await core.loadCandidates("today");
    expect(core.candidatesStore.get().today).toMatchObject({ data: older, fromCache: true, fetchedAt: null });
  });

  it("rejects a payload for another horizon", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ ...payload(Date.now()), window: { horizon: "week", start: "", end: "" } })));
    const { core } = await fresh();
    await core.loadCandidates("today");
    expect(core.candidatesStore.get().today.state).toBe("error");
  });

  it("seeds with fetchedAt from generatedAt: an old embedded payload is refetched at once, a recent one isn't", async () => {
    const fetchMock = vi.fn(async () => ok(payload(Date.now())));
    vi.stubGlobal("fetch", fetchMock);
    const recent = await fresh();
    const r = payload(Date.now() - 60 * 1000);
    await recent.core.seedCandidates("today", r);
    expect(recent.core.candidatesStore.get().today.fetchedAt).toBe(Date.parse(r.generatedAt));
    await recent.core.loadCandidates("today");
    expect(fetchMock).not.toHaveBeenCalled();

    const stale = await fresh();
    await stale.core.seedCandidates("today", payload(Date.now() - 10 * 60 * 1000));
    await stale.core.loadCandidates("today");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not seed a payload whose window has ended", async () => {
    vi.stubGlobal("fetch", networkDown());
    const { core, idb } = await fresh();
    await core.seedCandidates("today", payload(Date.now() - 30 * HOUR, -60 * 1000));
    expect(core.candidatesStore.get().today.data).toBeNull();
    expect(await (await idb.getDb()).get("snapshots", "candidates:today")).toBeUndefined();
  });

  it("only overwrites the stored snapshot with a newer payload", async () => {
    vi.stubGlobal("fetch", networkDown());
    const first = await fresh();
    const db = await first.idb.getDb();
    const newer = payload(Date.now() - 60 * 1000, 12 * HOUR, ["newer"]);
    await db.put("snapshots", "candidates:today", { storedAt: 0, response: newer });

    const older = await fresh();
    await older.core.seedCandidates("today", payload(Date.now() - 3 * 60 * 1000, 12 * HOUR, ["older"]));
    expect((await (await older.idb.getDb()).get<{ response: CandidatesResponse }>("snapshots", "candidates:today"))!.response).toEqual(newer);

    const newest = payload(Date.now(), 12 * HOUR, ["newest"]);
    const later = await fresh();
    await later.core.seedCandidates("today", newest);
    expect((await (await later.idb.getDb()).get<{ response: CandidatesResponse }>("snapshots", "candidates:today"))!.response).toEqual(newest);
  });

  it("never reuses a payload whose window has ended, and shows loading (keeping it) while reloading", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const shown = payload(Date.now(), 60 * 1000, ["old"]);
      let release!: (r: Response) => void;
      const fetchMock = vi.fn(async () => ok(shown));
      vi.stubGlobal("fetch", fetchMock);
      const { core } = await fresh();
      await core.loadCandidates("today");

      vi.setSystemTime(Date.now() + 2 * 60 * 1000); // the window has ended, inside the 5-minute reuse
      const next = payload(Date.now(), 12 * HOUR, ["new"]);
      fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
      const load = core.loadCandidates("today");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(core.candidatesStore.get().today).toMatchObject({ data: shown, state: "loading" });
      release(ok(next));
      await load;
      expect(core.candidatesStore.get().today).toMatchObject({ data: next, state: "ready", fromCache: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a background retry after an error stays 'error' until it succeeds; a forced retry shows loading", async () => {
    vi.stubGlobal("fetch", networkDown());
    const { core } = await fresh();
    await core.loadCandidates("today");
    expect(core.candidatesStore.get().today.state).toBe("error");
    const background = core.loadCandidates("today");
    expect(core.candidatesStore.get().today.state).toBe("error");
    await background;
    const forced = core.loadCandidates("today", { force: true });
    expect(core.candidatesStore.get().today.state).toBe("loading");
    await forced;
  });
});

describe("candidatesView (what useCandidates reports)", () => {
  it("maps store entry, embedded payload and expiry to state", async () => {
    const { core } = await fresh();
    const view = core.candidatesView;
    const live = payload(Date.now());
    const entry = (state: "loading" | "ready" | "error", data: CandidatesResponse | null = null, fromCache = false) =>
      ({ data, state, fromCache, fetchedAt: null });

    // Embedded payload before the store has data: ready unless ended.
    expect(view(entry("loading"), live, false)).toEqual({ state: "ready", fromCache: false });
    expect(view(entry("loading"), live, true)).toEqual({ state: "loading", fromCache: false });
    expect(view(entry("error"), live, true)).toEqual({ state: "error", fromCache: false });
    // Store data: an ended payload is never "ready".
    expect(view(entry("ready", live, true), null, false)).toEqual({ state: "ready", fromCache: true });
    expect(view(entry("ready", live), null, true)).toEqual({ state: "loading", fromCache: false });
    expect(view(entry("error", live, true), null, true)).toEqual({ state: "error", fromCache: true });
    expect(view(entry("loading"), null, false)).toEqual({ state: "loading", fromCache: false });
  });
});
