-- Market-data cache (data plan section 6.4). Closed candles never change, so a range fetched once
-- is served from here afterwards and only the open tail goes upstream.

-- One row per closed bar. `source` is the venue and market ("binance:spot"); `time` is the bar's
-- open time in unix seconds, the same as the API's candles.
CREATE TABLE candles (
  source   TEXT    NOT NULL,
  symbol   TEXT    NOT NULL,
  interval TEXT    NOT NULL,
  time     INTEGER NOT NULL,
  open     REAL    NOT NULL,
  high     REAL    NOT NULL,
  low      REAL    NOT NULL,
  close    REAL    NOT NULL,
  volume   REAL    NOT NULL,
  PRIMARY KEY (source, symbol, interval, time)
) WITHOUT ROWID;

-- Stretches of open times known to be complete: every bar the venue has in [start_time, end_time]
-- is in `candles` (a gap inside means the venue has no bar there). start_time 0 = from the start
-- of the symbol's history. Overlapping or touching stretches are merged on write.
CREATE TABLE candle_ranges (
  source     TEXT    NOT NULL,
  symbol     TEXT    NOT NULL,
  interval   TEXT    NOT NULL,
  start_time INTEGER NOT NULL,
  end_time   INTEGER NOT NULL,
  PRIMARY KEY (source, symbol, interval, start_time)
) WITHOUT ROWID;

-- Point-in-time snapshots of polled values that the upstream does not keep for long (funding and
-- open interest beyond 30 days, Fear & Greed, headline batches). `payload` is JSON.
CREATE TABLE market_snapshots (
  source  TEXT    NOT NULL,
  kind    TEXT    NOT NULL,
  key     TEXT    NOT NULL,
  time    INTEGER NOT NULL,
  payload TEXT    NOT NULL,
  PRIMARY KEY (source, kind, key, time)
) WITHOUT ROWID;
