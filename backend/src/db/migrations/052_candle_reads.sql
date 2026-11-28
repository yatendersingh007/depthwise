-- Bookkeeping for the candle cache row cap (providers/candleCacheSweep.ts, CANDLE_CACHE_MAX_ROWS).
-- One row per cached key (venue and market, symbol, interval): when it was last read, rounded to
-- the throttle in candleCache.ts (a few minutes), and how many bars of it sit in `candles`. The
-- background sweep adds up `bars` (a small table) instead of counting the big one, and evicts the
-- keys with the oldest `last_read` first.
CREATE TABLE candle_reads (
  source    TEXT    NOT NULL,
  symbol    TEXT    NOT NULL,
  interval  TEXT    NOT NULL,
  last_read INTEGER NOT NULL, -- unix milliseconds
  bars      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source, symbol, interval)
) WITHOUT ROWID;

-- Oldest first, for the sweep.
CREATE INDEX candle_reads_last_read ON candle_reads (last_read);

-- Keys already cached before this migration count as read now, so the first sweep does not evict
-- hot keys ahead of cold ones.
INSERT INTO candle_reads (source, symbol, interval, last_read, bars)
  SELECT source, symbol, interval, CAST(strftime('%s', 'now') AS INTEGER) * 1000, COUNT(*)
  FROM candles
  GROUP BY source, symbol, interval;
