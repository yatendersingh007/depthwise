import { describe, expect, it } from "vitest";
import { parseBinance, toLiquidation } from "../binance/stream.js";
import { mergeBooks, niceStep, summarizeVolume, type VenueVolume } from "./aggregate.js";
import { LocalBook } from "./book.js";
import { bybitParser, bybitTicker, tradeId } from "./bybit.js";
import { isRegionBlock } from "./http.js";
import { fromInstId, okxCandle, okxParser, okxTicker, okxTrade } from "./okx.js";
import { pagedKlines, type PageFn } from "./paging.js";
import { parseMarketRef, qualify, splitSymbol } from "./symbols.js";
import type { Candle } from "./types.js";
import { DEFAULT_FUNDING_INTERVAL_HOURS, fundingIntervalFrom, toFundingPoint, toOpenInterestPoint, toPremiumIndex, toRatioPoint } from "./binanceFutures.js";

describe("Binance funding interval", () => {
  it("reads the perp's interval from /fapi/v1/fundingInfo, else the 8h default", () => {
    const rows = [
      { symbol: "MEMEUSDT", fundingIntervalHours: 4 },
      { symbol: "HOTUSDT", fundingIntervalHours: "1" },
      { symbol: "BADUSDT", fundingIntervalHours: 0 },
    ];
    expect(fundingIntervalFrom(rows, "MEMEUSDT")).toBe(4);
    expect(fundingIntervalFrom(rows, "HOTUSDT")).toBe(1);
    expect(fundingIntervalFrom(rows, "BTCUSDT")).toBe(DEFAULT_FUNDING_INTERVAL_HOURS);
    expect(fundingIntervalFrom(rows, "BADUSDT")).toBe(8);
  });
});

describe("market symbols", () => {
  it("defaults plain symbols to Binance spot and keeps them plain", () => {
    const ref = parseMarketRef("btcusdt");
    expect(ref).toEqual({ exchange: "binance", market: "spot", symbol: "BTCUSDT" });
    expect(qualify(ref!)).toBe("BTCUSDT");
  });

  it("parses qualified ids and round-trips them", () => {
    expect(parseMarketRef("OKX:ETHUSDT.P")).toEqual({ exchange: "okx", market: "perp", symbol: "ETHUSDT" });
    expect(parseMarketRef("bybit:solusdt")).toEqual({ exchange: "bybit", market: "spot", symbol: "SOLUSDT" });
    expect(qualify({ exchange: "binance", market: "perp", symbol: "BTCUSDT" })).toBe("BINANCE:BTCUSDT.P");
    expect(qualify(parseMarketRef("BINANCE:BTCUSDT")!)).toBe("BTCUSDT");
  });

  it("uses exchange/market params only for plain symbols", () => {
    expect(parseMarketRef("BTCUSDT", "bybit", "perp")).toEqual({ exchange: "bybit", market: "perp", symbol: "BTCUSDT" });
    expect(parseMarketRef("OKX:BTCUSDT", "bybit", "perp")).toEqual({ exchange: "okx", market: "spot", symbol: "BTCUSDT" });
  });

  it("rejects unknown venues and malformed symbols", () => {
    expect(parseMarketRef("KRAKEN:BTCUSD")).toBeNull();
    expect(parseMarketRef("BTC-USDT")).toBeNull();
    expect(parseMarketRef("BTCUSDT", "binance", "futures")).toBeNull();
    expect(parseMarketRef(42)).toBeNull();
  });

  it("splits symbols by quote suffix", () => {
    expect(splitSymbol("ETHFDUSD")).toEqual({ base: "ETH", quote: "FDUSD" });
    expect(splitSymbol("BTCUSDT")).toEqual({ base: "BTC", quote: "USDT" });
    expect(splitSymbol("USDT")).toBeNull();
  });
});

describe("Binance normalizers", () => {
  it("reads futures partial depth (b/a) like spot depth", () => {
    const msg = parseBinance("btcusdt@depth20@100ms", { e: "depthUpdate", s: "BTCUSDT", b: [["100.5", "2"]], a: [["101", "0.5"]] });
    expect(msg).toEqual({ type: "depth", stream: "btcusdt@depth20@100ms", symbol: "BTCUSDT", bids: [[100.5, 2]], asks: [[101, 0.5]] });
  });

  it("reads mark price updates", () => {
    const msg = parseBinance("btcusdt@markPrice@1s", { e: "markPriceUpdate", E: 5, s: "BTCUSDT", p: "100", i: "99.5", r: "0.0001", T: 28800000 });
    expect(msg).toEqual({
      type: "mark",
      stream: "btcusdt@markPrice@1s",
      symbol: "BTCUSDT",
      mark: { markPrice: 100, indexPrice: 99.5, fundingRate: 0.0001, nextFundingTime: 28800000, time: 5 },
    });
  });

  it("maps forceOrder sides to the liquidated position", () => {
    expect(toLiquidation({ s: "ETHUSDT", S: "SELL", p: "10", ap: "9", q: "3", z: "2", T: 7 })).toEqual({
      symbol: "ETHUSDT",
      side: "long",
      price: 9,
      qty: 2,
      notional: 18,
      time: 7,
    });
    expect(toLiquidation({ s: "ETHUSDT", S: "BUY", p: "10", ap: "0", q: "3", z: "0", T: 7 })?.side).toBe("short");
    expect(toLiquidation({ s: "X", S: "BUY", p: "1", q: "0", T: 1 })).toBeNull();
  });

  it("normalizes futures REST rows", () => {
    expect(toPremiumIndex({ symbol: "BTCUSDT", markPrice: "1", indexPrice: "2", lastFundingRate: "0.0003", interestRate: "0.0001", nextFundingTime: 9, time: 3 })).toEqual({
      symbol: "BTCUSDT",
      markPrice: 1,
      indexPrice: 2,
      fundingRate: 0.0003,
      interestRate: 0.0001,
      nextFundingTime: 9,
      time: 3,
    });
    expect(toFundingPoint({ fundingTime: 1, fundingRate: "-0.0001", markPrice: "" })).toEqual({ time: 1, rate: -0.0001, markPrice: null });
    expect(toOpenInterestPoint({ sumOpenInterest: "10", sumOpenInterestValue: "1000", timestamp: 2 })).toEqual({ time: 2, openInterest: 10, value: 1000 });
    expect(toRatioPoint({ longShortRatio: "1.5", longPosition: "0.6", shortPosition: "0.4", timestamp: 4 })).toEqual({ time: 4, ratio: 1.5, long: 0.6, short: 0.4 });
  });
});

describe("Bybit normalizers", () => {
  it("converts tickers (fractional percent, turnover = quote volume)", () => {
    expect(bybitTicker({ symbol: "BTCUSDT", lastPrice: "110", prevPrice24h: "100", highPrice24h: "120", lowPrice24h: "90", price24hPcnt: "0.1", turnover24h: "5000" })).toEqual({
      symbol: "BTCUSDT",
      price: 110,
      open: 100,
      high: 120,
      low: 90,
      changePct: 10,
      quoteVolume: 5000,
    });
  });

  it("keeps trade ids numeric and time ordered", () => {
    const a = tradeId(1000, "uuid-a");
    const b = tradeId(1001, "uuid-b");
    expect(Number.isSafeInteger(a)).toBe(true);
    expect(b).toBeGreaterThan(a);
  });

  it("parses klines with our interval names", () => {
    const p = bybitParser();
    const [msg] = p.parse(
      JSON.stringify({ topic: "kline.60.BTCUSDT", type: "snapshot", data: [{ start: 3600000, interval: "60", open: "1", high: "2", low: "0.5", close: "1.5", volume: "10", confirm: true }] }),
    );
    expect(msg).toEqual({
      type: "kline",
      stream: "kline.60.BTCUSDT",
      symbol: "BTCUSDT",
      interval: "1h",
      closed: true,
      candle: { time: 3600, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    });
  });

  it("merges derivative ticker deltas into the last snapshot", () => {
    const p = bybitParser();
    const topic = "tickers.BTCUSDT";
    p.parse(JSON.stringify({ topic, type: "snapshot", data: { symbol: "BTCUSDT", lastPrice: "100", prevPrice24h: "90", highPrice24h: "101", lowPrice24h: "89", price24hPcnt: "0.11", turnover24h: "1" } }));
    const [msg] = p.parse(JSON.stringify({ topic, type: "delta", data: { symbol: "BTCUSDT", lastPrice: "102" } }));
    expect(msg.type === "ticker" && msg.ticker).toMatchObject({ price: 102, open: 90, high: 101 });
  });

  it("maintains the order book from snapshot + deltas", () => {
    const p = bybitParser();
    const topic = "orderbook.50.BTCUSDT";
    p.parse(JSON.stringify({ topic, type: "snapshot", data: { s: "BTCUSDT", b: [["100", "1"], ["99", "2"]], a: [["101", "1"], ["102", "3"]] } }));
    const [msg] = p.parse(JSON.stringify({ topic, type: "delta", data: { s: "BTCUSDT", b: [["100", "0"], ["99.5", "4"]], a: [["101", "2"]] } }));
    expect(msg).toMatchObject({ type: "depth", symbol: "BTCUSDT", bids: [[99.5, 4], [99, 2]], asks: [[101, 2], [102, 3]] });
  });

  it("ignores acks and pongs", () => {
    expect(bybitParser().parse(JSON.stringify({ op: "pong", success: true }))).toEqual([]);
  });
});

describe("OKX normalizers", () => {
  it("maps instrument ids", () => {
    expect(fromInstId("BTC-USDT-SWAP")).toBe("BTCUSDT");
    expect(fromInstId("ETH-USDC")).toBe("ETHUSDC");
  });

  it("uses base volume for candles on both markets", () => {
    const row: [string, string, string, string, string, string, string, string, string] = ["60000", "1", "2", "0.5", "1.5", "300", "3", "4.5", "1"];
    expect(okxCandle(row, "spot").volume).toBe(300);
    expect(okxCandle(row, "perp").volume).toBe(3);
    expect(okxCandle(row, "spot").time).toBe(60);
  });

  it("prices swap volume in the quote asset", () => {
    const t = { instId: "BTC-USDT-SWAP", last: "100", open24h: "80", high24h: "110", low24h: "70", volCcy24h: "5" };
    expect(okxTicker(t, "perp")).toEqual({ symbol: "BTCUSDT", price: 100, open: 80, high: 110, low: 70, changePct: 25, quoteVolume: 500 });
    expect(okxTicker({ ...t, instId: "BTC-USDT" }, "spot").quoteVolume).toBe(5);
  });

  it("scales swap sizes by contract value", () => {
    expect(okxTrade({ tradeId: "7", px: "100", sz: "43.2", side: "sell", ts: "9" }, 0.01)).toEqual({ id: 7, price: 100, qty: 0.432, time: 9, sell: true });
    const p = okxParser(() => 0.01);
    const arg = { channel: "books", instId: "BTC-USDT-SWAP" };
    p.parse(JSON.stringify({ arg, action: "snapshot", data: [{ bids: [["100", "200", "0", "3"]], asks: [["101", "100", "0", "1"]] }] }));
    const [msg] = p.parse(JSON.stringify({ arg, action: "update", data: [{ bids: [["100", "0", "0", "0"], ["99", "50", "0", "1"]], asks: [] }] }));
    expect(msg).toMatchObject({ type: "depth", stream: "books:BTC-USDT-SWAP", symbol: "BTCUSDT", bids: [[99, 0.5]], asks: [[101, 1]] });
  });

  it("parses candle channels back to our intervals", () => {
    const p = okxParser(() => 1);
    const [msg] = p.parse(JSON.stringify({ arg: { channel: "candle1Dutc", instId: "ETH-USDT" }, data: [["86400000", "1", "2", "0.5", "1.5", "10", "15", "15", "0"]] }));
    expect(msg).toMatchObject({ type: "kline", symbol: "ETHUSDT", interval: "1d", closed: false, candle: { time: 86400, volume: 10 } });
    expect(p.parse("pong")).toEqual([]);
    expect(p.parse(JSON.stringify({ event: "subscribe", arg: { channel: "tickers", instId: "BTC-USDT" } }))).toEqual([]);
  });
});

describe("LocalBook", () => {
  it("sorts the best levels first and removes zero-quantity levels", () => {
    const b = new LocalBook();
    b.snapshot([[1, 1], [3, 1], [2, 1]], [[6, 1], [4, 1], [5, 1]]);
    b.apply([[3, 0]], [[4, 0], [3.5, 2]]);
    expect(b.top(2)).toEqual({ bids: [[2, 1], [1, 1]], asks: [[3.5, 2], [5, 1]] });
  });
});

describe("aggregates", () => {
  it("picks 1/2/5 steps near one basis point", () => {
    expect(niceStep(60000)).toBe(5);
    expect(niceStep(3000)).toBe(0.2);
    expect(niceStep(1.2345)).toBeCloseTo(0.0001);
  });

  it("merges venue books into conservative buckets", () => {
    const merged = mergeBooks(
      [
        { exchange: "binance", bids: [[100.4, 1], [99.9, 2]], asks: [[100.6, 1]] },
        { exchange: "okx", bids: [[100.2, 3]], asks: [[100.5, 2], [101.2, 1]] },
      ],
      0.5,
      10,
    );
    expect(merged.bestBid).toBe(100.4);
    expect(merged.bestAsk).toBe(100.5);
    expect(merged.bids).toEqual([
      { price: 100, qty: 4, venues: { binance: 1, okx: 3 } },
      { price: 99.5, qty: 2, venues: { binance: 2 } },
    ]);
    expect(merged.asks).toEqual([
      { price: 100.5, qty: 2, venues: { okx: 2 } },
      { price: 101, qty: 1, venues: { binance: 1 } },
      { price: 101.5, qty: 1, venues: { okx: 1 } },
    ]);
  });

  it("summarizes volume shares per venue and market", () => {
    const v = (exchange: VenueVolume["exchange"], market: VenueVolume["market"], quoteVolume: number): VenueVolume => ({
      exchange,
      market,
      symbol: "BTCUSDT",
      price: 1,
      changePct: 0,
      quoteVolume,
      share: 0,
    });
    const s = summarizeVolume("BTC", "USDT", [v("binance", "spot", 100), v("okx", "perp", 300)]);
    expect(s).toMatchObject({ total: 400, spot: 100, perp: 300 });
    expect(s.venues.map((x) => [x.exchange, x.share])).toEqual([
      ["okx", 0.75],
      ["binance", 0.25],
    ]);
  });
});

describe("pagedKlines", () => {
  const bars = (from: number, to: number): Candle[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ time: (from + i) * 60, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
  // A fake venue with 1m bars from minute 1000 to 4000 that returns the latest `limit` in range.
  const all = bars(1000, 4000);
  const calls: { start?: number; end?: number }[] = [];
  const page: PageFn = async ({ start, end, limit }) => {
    calls.push({ start, end });
    const inRange = all.filter((c) => (start == null || c.time * 1000 >= start) && (end == null || c.time * 1000 <= end));
    return inRange.slice(-limit);
  };

  it("pages backwards for the latest candles", async () => {
    const out = await pagedKlines(page, 300, "1m", { limit: 700 });
    expect(out).toHaveLength(700);
    expect(out[0].time).toBe(3301 * 60);
    expect(out.at(-1)!.time).toBe(4000 * 60);
  });

  it("reads forwards from before the listing to the first candle", async () => {
    calls.length = 0;
    const out = await pagedKlines(page, 300, "1m", { limit: 2, startTime: 0 });
    expect(out.map((c) => c.time)).toEqual([1000 * 60, 1001 * 60]);
  });

  it("reads forwards in windows up to endTime", async () => {
    const out = await pagedKlines(page, 300, "1m", { limit: 5000, startTime: 1500 * 60_000, endTime: 2400 * 60_000 });
    expect(out).toHaveLength(901);
    expect(out[0].time).toBe(1500 * 60);
    expect(out.at(-1)!.time).toBe(2400 * 60);
  });
});

describe("region blocks", () => {
  it("recognizes geo restriction responses", () => {
    expect(isRegionBlock(451, "")).toBe(true);
    expect(isRegionBlock(403, "The Amazon CloudFront distribution is configured to block access from your country.")).toBe(true);
    expect(isRegionBlock(403, "")).toBe(false);
    expect(isRegionBlock(500, "restricted")).toBe(false);
  });
});
