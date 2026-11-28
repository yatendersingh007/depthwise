/** Past this many keys a sweep is considered; below it the map is small enough to leave alone. */
const SWEEP_AT = 5000;
/** The most keys one limiter holds. Past it the keys idle the longest are dropped, so memory is bounded. */
export const MAX_HIT_KEYS = 50_000;

/**
 * Hit timestamps per key for a sliding-window limiter, with bounds an attacker cannot push past:
 * a hard key cap (the map is kept in order of last write, so the front is the longest idle) and a
 * sweep of expired keys that runs at most once per `min(windowMs, 60 s)`, so a flood of distinct
 * keys costs one scan per interval rather than one per request.
 */
export function hitStore(windowMs: number, maxKeys = MAX_HIT_KEYS) {
  const hits = new Map<string, number[]>();
  const sweepEvery = Math.min(windowMs, 60_000);
  let lastSweep = 0;
  let sweepCount = 0;

  const sweep = (now: number) => {
    lastSweep = now;
    sweepCount++;
    for (const [key, times] of hits) if (times.length === 0 || times[times.length - 1] <= now - windowMs) hits.delete(key);
  };

  return {
    /** The key's hits still inside the window (a fresh array). */
    recent: (key: string, now: number): number[] => (hits.get(key) ?? []).filter((t) => t > now - windowMs),
    save(key: string, times: number[], now: number) {
      if (hits.size > SWEEP_AT && now - lastSweep >= sweepEvery) sweep(now);
      hits.delete(key);
      if (hits.size >= maxKeys) hits.delete(hits.keys().next().value as string);
      hits.set(key, times);
    },
    size: () => hits.size,
    sweeps: () => sweepCount,
  };
}
