import { hitStore, MAX_HIT_KEYS } from "../http/hitStore.js";

/**
 * In-memory sliding window keyed by any string (here a user id): at most `max` hits in any
 * `windowMs`. Per-process, like the auth limiter: the deployment runs exactly one backend
 * instance per database file (SQLite single writer; one Dhan login, see DEPLOY.md), so
 * per-process budgets cannot be multiplied by replicas. If that changes, move to a shared store.
 */
export function slidingWindow(windowMs: number, max: number, maxKeys = MAX_HIT_KEYS) {
  const store = hitStore(windowMs, maxKeys);
  return {
    /** Records a hit and returns 0, or returns the ms to wait when the key is over the limit. */
    take(key: string, now = Date.now()): number {
      const recent = store.recent(key, now);
      if (recent.length >= max) {
        store.save(key, recent, now);
        return recent[0] + windowMs - now;
      }
      recent.push(now);
      store.save(key, recent, now);
      return 0;
    },
  };
}
