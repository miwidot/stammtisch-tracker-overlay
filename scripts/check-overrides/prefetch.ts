/**
 * Start independent requests together. Observe all rejections immediately,
 * even if an earlier check aborts the run. Await the original promises in
 * report order so the first failing section still owns the error.
 */
export function prefetch<K extends string, T>(keys: readonly K[], load: (key: K) => Promise<T>) {
  const pending = new Map(keys.map((key) => [key, load(key)]));
  void Promise.allSettled(pending.values());
  return (key: K) => pending.get(key)!;
}
