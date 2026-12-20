// =============================================================================
// core/manifest-cache.js
// PURE (clock injected). A small TTL cache for lookups that rebuild restored attachments from the library manifest,
// shared by every conversation opened in this page: reopening several chats does not repeat the same lookups.
// Entries expire after `ttlMs`; `invalidate()` drops everything (call it when the library changes) and
// `generation` lets an in-flight lookup notice it was invalidated and not store a stale result.
// =============================================================================

export function createTtlCache({ ttlMs = 60_000, maxEntries = 200, now = () => Date.now() } = {}) {
  const entries = new Map(); // key -> { at, value }
  let generation = 0;

  const fresh = (entry) => entry && now() - entry.at < ttlMs;

  const cache = {
    get generation() { return generation; },
    get size() { return entries.size; },
    get(key) {
      const entry = entries.get(key);
      if (fresh(entry)) return entry.value;
      if (entry) entries.delete(key);
      return undefined;
    },
    has(key) { return cache.get(key) !== undefined; },
    set(key, value) {
      if (value === undefined) return;
      entries.delete(key);
      entries.set(key, { at: now(), value });
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    },
    delete(key) { return entries.delete(key); },
    invalidate() { entries.clear(); generation += 1; },
    /**
     * Returns the cached value, or runs `loader()` once (concurrent callers share it) and caches a non-null result.
     * `force` skips the cached value. A result loaded before an invalidate() is returned but not stored.
     */
    async getOrLoad(key, loader, { force = false } = {}) {
      if (!force) {
        const hit = cache.get(key);
        if (hit !== undefined) return hit;
        const pending = inflight.get(key);
        if (pending) return pending;
      }
      const startedAt = generation;
      const run = (async () => {
        try {
          const value = await loader();
          if (value != null && startedAt === generation) cache.set(key, value);
          return value;
        } finally {
          if (inflight.get(key) === run) inflight.delete(key);
        }
      })();
      inflight.set(key, run);
      return run;
    },
  };
  const inflight = new Map();
  return cache;
}
