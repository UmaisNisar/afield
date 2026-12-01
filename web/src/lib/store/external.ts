/** A minimal observable value for useSyncExternalStore. Each `set` must pass a new object. */
export interface Observable<T> {
  get(): T;
  set(next: T): void;
  subscribe(fn: () => void): () => void;
}

export function observable<T>(initial: T): Observable<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      for (const fn of [...listeners]) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
