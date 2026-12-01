/**
 * A per-instance TTL memo keyed by a string. Concurrent callers share one in-flight promise, and
 * a rejected promise is forgotten at once so the next caller retries. Serverless instances each
 * keep their own copy; the CDN (s-maxage) is the shared cache in front of them.
 */
export function memoize<K extends string, V>(
  load: (key: K) => Promise<V>,
  ttlMs: number,
  clock: () => number = Date.now,
): (key: K) => Promise<V> {
  const entries = new Map<K, { expires: number; value: Promise<V> }>();
  return (key: K) => {
    const now = clock();
    const hit = entries.get(key);
    if (hit && hit.expires > now) return hit.value;
    const value = load(key);
    const entry = { expires: now + ttlMs, value };
    entries.set(key, entry);
    value.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    return value;
  };
}
