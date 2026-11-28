import type { DatabaseSync } from "node:sqlite";
import type { Candle } from "../binance/rest.js";
import type { Interval } from "../config.js";
import { PROVIDERS } from "../exchanges/registry.js";
import type { ExchangeAdapter, KlineQuery, MarketContext } from "../exchanges/types.js";

/**
 * SQLite candle cache (data plan section 6.4, migration 007_candles.sql).
 *
 * Closed bars never change. Every closed bar fetched from a venue is stored, together with the
 * stretch of open times the fetch is known to cover completely. A later request that falls inside
 * a covered stretch is served from SQLite; a request for the latest bars reads the cache and asks
 * the venue only for the tail since the last cached bar. Open bars are never stored.
 */

export interface CandleKey {
  /** Venue and market, e.g. "binance:spot". */
  source: string;
  symbol: string;
  interval: Interval;
}

export interface CoveredRange {
  /** Open times in unix seconds, inclusive. start 0 = from the start of the symbol's history. */
  start: number;
  end: number;
}

export interface CandleStore {
  /** Up to `limit` stored bars with open time in [from, to], ascending. `newest` keeps the latest ones. */
  rows(key: CandleKey, from: number, to: number, limit: number, newest: boolean): Candle[];
  put(key: CandleKey, candles: readonly Candle[]): void;
  ranges(key: CandleKey): CoveredRange[];
  /** Records a complete stretch, merging it with overlapping or touching ones (at most MAX_RANGES_PER_KEY are kept per key). */
  addRange(key: CandleKey, range: CoveredRange): void;
}

const MINUTE = 60_000;
/** Nominal bar length, used for estimates only (a month is taken as 31 days). */
export const INTERVAL_MS: Readonly<Record<Interval, number>> = {
  "1m": MINUTE,
  "3m": 3 * MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "2h": 120 * MINUTE,
  "4h": 240 * MINUTE,
  "6h": 360 * MINUTE,
  "12h": 720 * MINUTE,
  "1d": 1440 * MINUTE,
  "3d": 3 * 1440 * MINUTE,
  "1w": 7 * 1440 * MINUTE,
  "1M": 31 * 1440 * MINUTE,
};

/** When the bar opening at `timeSec` closes (ms). Months use the calendar. */
export function barCloseMs(timeSec: number, interval: Interval): number {
  if (interval === "1M") {
    const d = new Date(timeSec * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return timeSec * 1000 + INTERVAL_MS[interval];
}

/**
 * Most covered stretches kept per (source, symbol, interval). Every read of a key lists its stretches,
 * so a caller who scatters one-bar reads across the history (stretches that never touch) must not be
 * able to grow the list without bound. Past the cap the smallest stretches are forgotten (their bars
 * stay; a later read of that part just asks the venue again).
 */
export const MAX_RANGES_PER_KEY = 256;

/** The tail fetch asks for at most this many bars; a cache older than that is refetched whole. */
const MAX_TAIL = 1000;

export type CacheOutcome = "hit" | "tail" | "miss" | "bypass";

export interface CachedKlines {
  candles: Candle[];
  /**
   * hit = served from SQLite; tail = cache plus the venue's newest bars; miss = fetched from the venue;
   * bypass = fetched from the venue for one user (a per-user feed, never stored in the shared cache).
   */
  cache: CacheOutcome;
  /** Every bar in the answer is closed and the same request will always get the same answer. */
  immutable: boolean;
}

/**
 * Candles for `q` (same meaning as ExchangeAdapter.klines), served from `store` where it can and
 * from `fetch` otherwise. Everything fetched that is closed is stored for next time.
 */
export async function readKlines(
  store: CandleStore,
  key: CandleKey,
  q: KlineQuery,
  fetch: (q: KlineQuery) => Promise<Candle[]>,
  now = Date.now(),
): Promise<CachedKlines> {
  const { interval } = key;
  const closed = (c: Candle) => barCloseMs(c.time, interval) <= now;
  const startSec = q.startTime != null ? Math.ceil(q.startTime / 1000) : null;
  const endSec = q.endTime != null ? Math.floor(q.endTime / 1000) : null;
  /** Every bar that opens at or before endTime has closed. */
  const endClosed = endSec != null && barCloseMs(endSec, interval) <= now;
  const ranges = store.ranges(key);

  /** Stores the closed bars of a fetch and the stretch it covers. */
  const save = (candles: Candle[], start: number | null, reachedEnd: boolean) => {
    const done = candles.filter(closed);
    if (done.length) store.put(key, done);
    // A fetch that came back short reached its end bound (endTime, or the newest bar).
    const end = reachedEnd && endClosed ? endSec! : done.length ? done[done.length - 1].time : null;
    const from = start ?? (done.length ? done[0].time : null);
    if (end != null && from != null && end >= from) store.addRange(key, { start: from, end });
  };

  // ---- Forward read from startTime ----
  if (startSec != null) {
    const r = ranges.find((x) => x.start <= startSec && x.end >= startSec);
    if (r) {
      const upto = endSec != null ? Math.min(endSec, r.end) : r.end;
      const rows = store.rows(key, startSec, upto, q.limit, false);
      if (rows.length === q.limit || (endSec != null && r.end >= endSec)) return { candles: rows, cache: "hit", immutable: true };
    }
    const fetched = await fetch(q);
    save(fetched, startSec, fetched.length < q.limit);
    const allClosed = fetched.every(closed);
    return { candles: fetched, cache: "miss", immutable: allClosed && (endClosed || fetched.length === q.limit) };
  }

  // ---- Backward read: the latest `limit` bars up to a closed endTime ----
  if (endSec != null && endClosed) {
    const rows = store.rows(key, 0, endSec, q.limit, true);
    const from = rows.length ? rows[0].time : endSec;
    const r = ranges.find((x) => x.start <= from && x.end >= endSec);
    if (r && (rows.length === q.limit || r.start === 0)) return { candles: rows, cache: "hit", immutable: true };
    const fetched = await fetch(q);
    // A short answer reached the start of the symbol's history.
    save(fetched, fetched.length < q.limit ? 0 : null, true);
    return { candles: fetched, cache: "miss", immutable: true };
  }

  // ---- The latest bars: cache plus the venue's tail ----
  if (endSec == null && ranges.length) {
    const r = ranges.reduce((a, b) => (b.end > a.end ? b : a));
    const behind = Math.ceil((now - barCloseMs(r.end, interval)) / INTERVAL_MS[interval]);
    const tailLimit = Math.max(2, behind + 3);
    if (tailLimit <= MAX_TAIL) {
      const tail = await fetch({ limit: tailLimit, startTime: r.end * 1000 });
      // Read from the last cached bar onwards, so it joins the stretch; it must also reach the newest bar (came back short).
      if (tail.length && tail.length < tailLimit) {
        const need = q.limit - tail.length;
        const older = need > 0 ? store.rows(key, r.start, tail[0].time - 1, need, true) : [];
        if (need <= 0 || older.length === need || r.start === 0) {
          save(tail, r.end, false);
          return { candles: [...older, ...tail].slice(-q.limit), cache: "tail", immutable: false };
        }
      }
    }
  }

  const fetched = await fetch(q);
  save(fetched, endSec == null && fetched.length < q.limit ? 0 : null, false);
  return { candles: fetched, cache: "miss", immutable: false };
}

/** A CandleStore on the app database (tables from 007_candles.sql). */
export function sqliteCandleStore(db: DatabaseSync): CandleStore {
  const oldest = db.prepare(
    `SELECT time, open, high, low, close, volume FROM candles
     WHERE source = ? AND symbol = ? AND interval = ? AND time BETWEEN ? AND ? ORDER BY time ASC LIMIT ?`,
  );
  const newest = db.prepare(
    `SELECT time, open, high, low, close, volume FROM candles
     WHERE source = ? AND symbol = ? AND interval = ? AND time BETWEEN ? AND ? ORDER BY time DESC LIMIT ?`,
  );
  const upsert = db.prepare(
    `INSERT INTO candles (source, symbol, interval, time, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, symbol, interval, time) DO UPDATE SET open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close, volume = excluded.volume`,
  );
  const listRanges = db.prepare(
    "SELECT start_time, end_time FROM candle_ranges WHERE source = ? AND symbol = ? AND interval = ? ORDER BY start_time",
  );
  const deleteRange = db.prepare("DELETE FROM candle_ranges WHERE source = ? AND symbol = ? AND interval = ? AND start_time = ?");
  const insertRange = db.prepare("INSERT INTO candle_ranges (source, symbol, interval, start_time, end_time) VALUES (?, ?, ?, ?, ?)");

  const toCandle = (r: Record<string, unknown>): Candle => ({
    time: Number(r.time),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
  });

  const tx = (fn: () => void) => {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };

  const ranges = (k: CandleKey): CoveredRange[] =>
    listRanges.all(k.source, k.symbol, k.interval).map((r) => ({ start: Number(r.start_time), end: Number(r.end_time) }));

  return {
    rows(k, from, to, limit, latest) {
      if (limit <= 0 || to < from) return [];
      const list = (latest ? newest : oldest).all(k.source, k.symbol, k.interval, from, to, limit).map(toCandle);
      return latest ? list.reverse() : list;
    },
    put(k, candles) {
      if (!candles.length) return;
      tx(() => {
        for (const c of candles) upsert.run(k.source, k.symbol, k.interval, c.time, c.open, c.high, c.low, c.close, c.volume);
      });
    },
    ranges,
    addRange(k, range) {
      tx(() => {
        let { start, end } = range;
        const apart: CoveredRange[] = [];
        // Touching = no open time fits between them (a request bound one second from a bar).
        for (const r of ranges(k)) {
          if (r.start > end + 1 || r.end + 1 < start) {
            apart.push(r);
            continue;
          }
          start = Math.min(start, r.start);
          end = Math.max(end, r.end);
          deleteRange.run(k.source, k.symbol, k.interval, r.start);
        }
        insertRange.run(k.source, k.symbol, k.interval, start, end);
        // Over the cap: forget the smallest stretches (oldest first among equals). The one just written stays.
        const excess = apart.length + 1 - MAX_RANGES_PER_KEY;
        if (excess > 0) {
          const forget = [...apart].sort((a, b) => a.end - a.start - (b.end - b.start) || a.start - b.start).slice(0, excess);
          for (const r of forget) deleteRange.run(k.source, k.symbol, k.interval, r.start);
        }
      });
    },
  };
}

const DAY_MS = 24 * 3600_000;

/**
 * How long snapshots are kept. Kinds listed in HISTORY_KINDS feed a history chart and are kept
 * long; every other kind only backs the "last good value" after a restart, so a couple of weeks
 * is plenty. Without this the table would grow forever.
 */
export const SNAPSHOT_RETENTION_MS = { history: 400 * DAY_MS, fallback: 14 * DAY_MS } as const;
/** `source/kind` pairs whose snapshots are a history users browse (coinalyze/index.ts `history`). */
export const HISTORY_KINDS: ReadonlySet<string> = new Set(["coinalyze/aggregate"]);
/** A retention sweep runs when the store opens and after every this many writes. */
export const PRUNE_EVERY = 200;

/** Stores and reads point-in-time snapshots (funding, open interest, sentiment) in market_snapshots. */
export function snapshotStore(db: DatabaseSync, now: () => number = Date.now) {
  const insert = db.prepare(
    "INSERT INTO market_snapshots (source, kind, key, time, payload) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET payload = excluded.payload",
  );
  const list = db.prepare(
    "SELECT time, payload FROM market_snapshots WHERE source = ? AND kind = ? AND key = ? AND time BETWEEN ? AND ? ORDER BY time DESC LIMIT ?",
  );
  const pruneOld = db.prepare("DELETE FROM market_snapshots WHERE time < ? AND (source || '/' || kind) NOT IN (SELECT value FROM json_each(?))");
  const pruneHistory = db.prepare("DELETE FROM market_snapshots WHERE time < ? AND (source || '/' || kind) IN (SELECT value FROM json_each(?))");
  let writes = 0;
  const prune = () => {
    const kinds = JSON.stringify([...HISTORY_KINDS]);
    const t = now();
    const a = Number(pruneOld.run(t - SNAPSHOT_RETENTION_MS.fallback, kinds).changes);
    const b = Number(pruneHistory.run(t - SNAPSHOT_RETENTION_MS.history, kinds).changes);
    return a + b;
  };
  try {
    prune();
  } catch (err) {
    console.warn("[data] snapshot retention sweep failed:", err instanceof Error ? err.message : err);
  }
  return {
    put(source: string, kind: string, key: string, time: number, payload: unknown) {
      insert.run(source, kind, key, time, JSON.stringify(payload));
      if (++writes % PRUNE_EVERY === 0) prune();
    },
    /** Deletes snapshots past their retention; returns how many rows went. */
    prune,
    /** Newest first. */
    list<T>(source: string, kind: string, key: string, opts: { from?: number; to?: number; limit?: number } = {}): { time: number; payload: T }[] {
      return list
        .all(source, kind, key, opts.from ?? 0, opts.to ?? Number.MAX_SAFE_INTEGER, opts.limit ?? 1000)
        .map((r) => ({ time: Number(r.time), payload: JSON.parse(String(r.payload)) as T }));
    },
  };
}

const stores = new WeakMap<DatabaseSync, CandleStore>();

/** The candle store of a database (one per database, statements prepared once). */
export function candleStoreOf(db: DatabaseSync): CandleStore {
  let s = stores.get(db);
  if (!s) stores.set(db, (s = sqliteCandleStore(db)));
  return s;
}

/**
 * An adapter's klines through the cache: what `/klines`, the alert engine and the AI tools all read.
 *
 * A per-user provider (ProviderInfo.perUser, e.g. a user's own Dhan login) is never cached: the
 * candles table is shared by every user, so its bars are fetched for `ctx.userId` alone each time
 * and nothing is written. The same holds for intervals the adapter marks not cacheable.
 */
export async function cachedKlines(
  db: DatabaseSync,
  adapter: Pick<ExchangeAdapter, "exchange" | "market" | "klines" | "cacheable">,
  symbol: string,
  interval: Interval,
  q: KlineQuery,
  now = Date.now(),
  ctx?: MarketContext,
): Promise<CachedKlines> {
  if (PROVIDERS[adapter.exchange]?.perUser === true || adapter.cacheable?.(interval) === false) {
    return { candles: await adapter.klines(symbol, interval, q, ctx), cache: "bypass", immutable: false };
  }
  const key = { source: `${adapter.exchange}:${adapter.market}`, symbol, interval };
  return readKlines(candleStoreOf(db), key, q, (query) => adapter.klines(symbol, interval, query, ctx), now);
}
