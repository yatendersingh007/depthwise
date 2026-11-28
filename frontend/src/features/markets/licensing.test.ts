import { describe, expect, it } from "vitest";
import {
  ALL_EXCHANGES,
  BROKER_VENUES,
  EXCHANGES,
  exchangesFor,
  feedBadge,
  feedMetaOf,
  isIndexLikeTicker,
  LIVE_STALE_MS,
  snapshotLabel,
  sourcesOnScreen,
  toOfferedVenue,
  venueLabel,
  venuesOf,
} from "../../lib/markets";
import { derivsFreshness, MARK_LIVE_MS } from "./format";

describe("Dhan attribution", () => {
  it("reads as data via Dhan", () => {
    expect(BROKER_VENUES.find((v) => v.id === "dhan")?.attribution.text).toBe("NSE, BSE and MCX data via Dhan");
  });
});

describe("venue gate", () => {
  it("offers only Binance unless the non-commercial flag is set", () => {
    expect(EXCHANGES.map((e) => e.id)).toEqual(["binance"]);
    expect(exchangesFor(false).map((e) => e.id)).toEqual(["binance"]);
    expect(exchangesFor(true).map((e) => e.id)).toEqual(["binance", "bybit", "okx"]);
  });

  it("still names a gated venue when an old saved symbol points at it", () => {
    expect(venueLabel("OKX:BTCUSDT.P")).toBe("OKX Perp");
  });

  it("gives every venue its own credit line", () => {
    for (const e of ALL_EXCHANGES) {
      expect(e.attribution.text).toContain(e.label);
      expect(e.attribution.url).toMatch(/^https:\/\//);
    }
  });
});

describe("attribution sources", () => {
  it("credits Binance always and each other venue on screen once", () => {
    expect(sourcesOnScreen({}).map((s) => s.id)).toEqual(["binance"]);
    expect(
      sourcesOnScreen(
        { charts: ["BTCUSDT", "BYBIT:ETHUSDT", "BYBIT:SOLUSDT.P"], focused: "BTCUSDT", watchlist: ["OKX:XRPUSDT"] },
        exchangesFor(true),
      ).map((s) => s.id),
    ).toEqual(["binance", "bybit", "okx"]);
  });

  it("does not credit a switched-off venue named by an old saved symbol", () => {
    expect(sourcesOnScreen({ charts: ["BYBIT:BTCUSDT"], watchlist: ["OKX:XRPUSDT"] }).map((s) => s.id)).toEqual(["binance"]);
    expect(venuesOf(["BYBIT:BTCUSDT"]).map((s) => s.id)).toEqual([]);
  });
});

describe("saved symbols on switched-off venues", () => {
  it("moves them to the Binance market of the same pair and type", () => {
    expect(toOfferedVenue("BYBIT:BTCUSDT")).toBe("BTCUSDT");
    expect(toOfferedVenue("OKX:ETHUSDT.P")).toBe("BINANCE:ETHUSDT.P");
  });

  it("leaves offered venues, unserved and odd ids alone", () => {
    expect(toOfferedVenue("BTCUSDT")).toBe("BTCUSDT");
    expect(toOfferedVenue("BINANCE:SOLUSDT.P")).toBe("BINANCE:SOLUSDT.P");
    expect(toOfferedVenue("BYBIT:BTCUSDT", exchangesFor(true))).toBe("BYBIT:BTCUSDT");
    expect(toOfferedVenue("NASDAQ:AAPL")).toBe("NASDAQ:AAPL");
    expect(toOfferedVenue("not a symbol")).toBe("not a symbol");
  });
});

describe("freshness badges", () => {
  const now = Date.UTC(2026, 10, 22, 14, 5, 30);

  it("reads the stamp off a hub message or REST payload", () => {
    expect(feedMetaOf({ type: "ticker", feed: "live", delaySec: 0, asOf: 5 })).toEqual({ feed: "live", delaySec: 0, asOf: 5 });
    expect(feedMetaOf({ type: "ticker" })).toBeNull();
    expect(feedMetaOf({ feed: "fresh", asOf: 1 })).toBeNull();
    expect(feedMetaOf(null)).toBeNull();
  });

  it("labels every feed kind", () => {
    expect(feedBadge({ feed: "live", delaySec: 0, asOf: now - 1000 }, now)).toMatchObject({ text: "LIVE", tone: "live" });
    expect(feedBadge({ feed: "delayed", delaySec: 900, asOf: now }, now)).toMatchObject({ text: "DELAYED 15M", tone: "delayed" });
    expect(feedBadge({ feed: "eod", delaySec: 0, asOf: now }, now).text).toBe("EOD");
    expect(feedBadge({ feed: "daily_ref", delaySec: 0, asOf: now }, now).text).toBe("DAILY REF");
    expect(feedBadge({ feed: "closed", delaySec: 0, asOf: now }, now)).toMatchObject({ text: "CLOSED", tone: "closed" });
  });

  it("stops calling a stalled live feed LIVE", () => {
    const b = feedBadge({ feed: "live", delaySec: 0, asOf: now - LIVE_STALE_MS - 1000 }, now);
    expect(b).toMatchObject({ text: "DELAYED", tone: "delayed" });
    expect(b.title).toMatch(/No update for 5m/);
  });

  it("stamps snapshots with a UTC clock time", () => {
    expect(snapshotLabel(now)).toBe("Snapshot 14:05 UTC");
  });

  it("shows derivatives as live only while the mark stream updates", () => {
    expect(derivsFreshness(now - 10_000, now - 1000, now)).toEqual({ kind: "live", asOf: now - 1000 });
    expect(derivsFreshness(now - 10_000, now - MARK_LIVE_MS - 1, now)).toEqual({ kind: "snapshot", asOf: now - 10_000 });
    expect(derivsFreshness(now - 10_000, null, now)).toEqual({ kind: "snapshot", asOf: now - 10_000 });
    expect(derivsFreshness(undefined, null, now)).toBeNull();
  });
});

describe("index look-alike tickers", () => {
  it("flags tokens named after stock indexes and funds", () => {
    for (const id of ["SPXUSDT", "SPYBUSDT", "QQQBUSDT", "XSPYUSDT", "OKX:SPYUSDT.P", "OKX:QQQUSDT.P", "NDXUSDT"]) expect(isIndexLikeTicker(id), id).toBe(true);
  });

  it("flags tokenised stocks and leveraged ETFs (wrapped names)", () => {
    for (const id of ["NVDABUSDT", "TSLABUSDT", "AAPLBUSDT", "MSTRBUSDT", "COINBUSDT", "SOXLBUSDT", "TQQQBUSDT", "SQQQBUSDT", "TSLAXUSDT", "BYBIT:NVDAXUSDT"])
      expect(isIndexLikeTicker(id), id).toBe(true);
  });

  it("leaves ordinary crypto pairs alone", () => {
    for (const id of ["BTCUSDT", "XRPUSDT", "BNBUSDT", "SPELLUSDT", "QNTUSDT", "XVSUSDT", "SUSHIUSDT", "DIAUSDT", "COINUSDT", "METAUSDT", "IMXUSDT", "ARBUSDT", "CRVUSDT"])
      expect(isIndexLikeTicker(id), id).toBe(false);
  });
});
