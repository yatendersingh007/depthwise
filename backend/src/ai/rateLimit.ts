const SWEEP_AT = 5000;

/**
 * In-memory sliding window keyed by any string (here a user id): at most `max` hits in any
 * `windowMs`. Per-process, like the auth limiter: the deployment runs exactly one backend
 * instance per database file (SQLite single writer; one Dhan login, see DEPLOY.md), so
 * per-process budgets cannot be multiplied by replicas. If that changes, move to a shared store.
 */
export function slidingWindow(windowMs: number, max: number) {
  const hits = new Map<string, number[]>();
  return {
    /** Records a hit and returns 0, or returns the ms to wait when the key is over the limit. */
    take(key: string, now = Date.now()): number {
      if (hits.size > SWEEP_AT) {
        for (const [k, times] of hits) if (times[times.length - 1] <= now - windowMs) hits.delete(k);
      }
      const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return recent[0] + windowMs - now;
      }
      recent.push(now);
      hits.set(key, recent);
      return 0;
    },
  };
}
