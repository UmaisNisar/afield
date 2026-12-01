/**
 * A tiny IndexedDB wrapper for on-device data (docs/PRIVACY.md §1). One database, "afield":
 *
 *   saves      key = event id            value = SavedEvent
 *   signals    key = auto-increment      value = SignalEvent (insertion order = time order)
 *   settings   key = setting name        value = any JSON-safe value
 *   snapshots  key = e.g. "candidates:week"  value = { storedAt, response }
 *
 * Every call is wrapped: reads that fail return empty, writes that fail return false. When
 * IndexedDB can't be opened at all (some private modes, old WebViews), the same API runs on
 * memory for this page and `available` is false, so the UI can say "won't be kept".
 *
 * Changes are announced across tabs on a BroadcastChannel; modules reload what changed.
 */

export const DB_NAME = "afield";
export const DB_VERSION = 1;
export const STORES = ["saves", "signals", "settings", "snapshots"] as const;
export type StoreName = (typeof STORES)[number];

export interface Db {
  /** false = IndexedDB unavailable; data lives in memory for this page only. */
  readonly available: boolean;
  get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined>;
  getAll<T>(store: StoreName): Promise<T[]>;
  /** Keys and values in key order (for auto-increment stores: insertion order). */
  entries<T>(store: StoreName): Promise<Array<[IDBValidKey, T]>>;
  put(store: StoreName, key: IDBValidKey, value: unknown): Promise<boolean>;
  putMany(store: StoreName, items: ReadonlyArray<readonly [IDBValidKey, unknown]>): Promise<boolean>;
  /** Auto-increment stores only. Returns the new key, or null on failure. */
  add(store: StoreName, value: unknown): Promise<IDBValidKey | null>;
  deleteKeys(store: StoreName, keys: readonly IDBValidKey[]): Promise<boolean>;
  clear(stores: readonly StoreName[]): Promise<boolean>;
}

/* ------------------------------------------------------------------ IndexedDB-backed */

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
  });
}

function upgrade(db: IDBDatabase, oldVersion: number): void {
  // Versioned: each step runs once, in order. Add `if (oldVersion < 2) { … }` for the next change.
  if (oldVersion < 1) {
    db.createObjectStore("saves");
    db.createObjectStore("signals", { autoIncrement: true });
    db.createObjectStore("settings");
    db.createObjectStore("snapshots");
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      const timer = setTimeout(() => resolve(null), 3000); // a blocked open must not hang the app
      request.onupgradeneeded = (event) => upgrade(request.result, event.oldVersion);
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        // Another tab opened a newer version: close so its upgrade can run; next call reopens.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      request.onblocked = () => {
        clearTimeout(timer);
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

function idbBacked(db: IDBDatabase): Db {
  const run = async <T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T>) => {
    const tx = db.transaction(store, mode);
    const [result] = await Promise.all([fn(tx.objectStore(store)), done(tx)]);
    return result;
  };
  return {
    available: true,
    async get<T>(store: StoreName, key: IDBValidKey) {
      try {
        return (await run(store, "readonly", (s) => promisify(s.get(key)))) as T | undefined;
      } catch {
        return undefined;
      }
    },
    async getAll<T>(store: StoreName) {
      try {
        return (await run(store, "readonly", (s) => promisify(s.getAll()))) as T[];
      } catch {
        return [];
      }
    },
    async entries<T>(store: StoreName) {
      try {
        return await run(store, "readonly", async (s) => {
          const [keys, values] = await Promise.all([promisify(s.getAllKeys()), promisify(s.getAll())]);
          return keys.map((k, i) => [k, values[i] as T] as [IDBValidKey, T]);
        });
      } catch {
        return [];
      }
    },
    async put(store, key, value) {
      try {
        await run(store, "readwrite", (s) => promisify(s.put(value, key)));
        return true;
      } catch {
        return false;
      }
    },
    async putMany(store, items) {
      if (items.length === 0) return true;
      try {
        await run(store, "readwrite", async (s) => {
          for (const [key, value] of items) s.put(value, key);
        });
        return true;
      } catch {
        return false;
      }
    },
    async add(store, value) {
      try {
        return await run(store, "readwrite", (s) => promisify(s.add(value)));
      } catch {
        return null;
      }
    },
    async deleteKeys(store, keys) {
      if (keys.length === 0) return true;
      try {
        await run(store, "readwrite", async (s) => {
          for (const key of keys) s.delete(key);
        });
        return true;
      } catch {
        return false;
      }
    },
    async clear(stores) {
      try {
        const tx = db.transaction([...stores], "readwrite");
        for (const name of stores) tx.objectStore(name).clear();
        await done(tx);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/* ------------------------------------------------------------------ memory fallback */

function memoryBacked(): Db {
  const data = new Map<StoreName, Map<IDBValidKey, unknown>>(STORES.map((s) => [s, new Map()]));
  let nextKey = 1;
  const storeOf = (name: StoreName) => data.get(name) as Map<IDBValidKey, unknown>;
  const clone = <T>(value: T): T => (value === undefined ? value : structuredClone(value));
  return {
    available: false,
    get: async <T>(store: StoreName, key: IDBValidKey) => clone(storeOf(store).get(key) as T | undefined),
    getAll: async <T>(store: StoreName) => [...storeOf(store).values()].map((v) => clone(v as T)),
    entries: async <T>(store: StoreName) =>
      [...storeOf(store).entries()].map(([k, v]) => [k, clone(v as T)] as [IDBValidKey, T]),
    put: async (store, key, value) => {
      storeOf(store).set(key, clone(value));
      return true;
    },
    putMany: async (store, items) => {
      for (const [key, value] of items) storeOf(store).set(key, clone(value));
      return true;
    },
    add: async (store, value) => {
      const key = nextKey++;
      storeOf(store).set(key, clone(value));
      return key;
    },
    deleteKeys: async (store, keys) => {
      for (const key of keys) storeOf(store).delete(key);
      return true;
    },
    clear: async (stores) => {
      for (const name of stores) storeOf(name).clear();
      return true;
    },
  };
}

/* ------------------------------------------------------------------ access + change announcements */

let dbPromise: Promise<Db> | null = null;

/** The database, opened once per page. Never rejects. */
export function getDb(): Promise<Db> {
  dbPromise ??= openIdb().then((db) => (db ? idbBacked(db) : memoryBacked()));
  return dbPromise;
}

type ChangeListener = () => void;
const listeners = new Map<StoreName, Set<ChangeListener>>();
let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel("afield-store");
      // Node (tests) keeps the process alive for an open channel; browsers have no unref.
      (channel as unknown as { unref?: () => void }).unref?.();
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data as { stores?: unknown } | null;
        if (!data || !Array.isArray(data.stores)) return;
        fire(data.stores.filter((s): s is StoreName => (STORES as readonly unknown[]).includes(s)));
      };
    }
  } catch {
    channel = null;
  }
  return channel;
}

function fire(stores: readonly StoreName[]): void {
  for (const store of stores) for (const fn of listeners.get(store) ?? []) fn();
}

/** Called when another tab (or, for `announce(…, true)`, this tab) changed `store`. */
export function onStoreChange(store: StoreName, fn: ChangeListener): () => void {
  getChannel();
  let set = listeners.get(store);
  if (!set) listeners.set(store, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

/**
 * Tell other tabs that `stores` changed. `local` also tells listeners in this tab (used when one
 * module wipes another's data, e.g. Reset personalisation clearing signals).
 */
export function announce(stores: readonly StoreName[], local = false): void {
  try {
    getChannel()?.postMessage({ stores });
  } catch {
    // A closed channel only costs cross-tab freshness.
  }
  if (local) fire(stores);
}

/**
 * Tests only: detach this module instance from other instances (no more cross-tab messages).
 * Its open connection is kept, so late writes from it can't land in the next test's database.
 */
export function resetDbForTests(): void {
  channel?.close();
  channel = null;
  listeners.clear();
}
