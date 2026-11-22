import { describe, expect, it } from "vitest";
import { fakeMarket, makeCandles } from "../test/aiFakes.js";
import { runBacktest } from "./quant/backtest.js";
import { rsi, sma } from "./quant/indicators.js";
import { strategySpecSchema, type StrategySpec } from "./schemas.js";
import { executeTool, TOOL_DEFINITIONS } from "./tools.js";

const deps = { market: fakeMarket() };
const json = (s: string) => JSON.parse(s);

const SPEC: StrategySpec = {
  version: 1,
  name: "EMA 9/21",
  strategy: "maCross",
  params: { type: "ema", fast: 9, slow: 21 },
  direction: "long",
  sizePct: 100,
  feePct: 0.1,
  stopPct: 0,
  takePct: 0,
};

describe("tool definitions", () => {
  it("are object schemas with eager input streaming and unique names", () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining(["get_klines", "compute_indicators", "get_orderbook_summary", "get_funding_oi", "run_backtest", "propose_alert", "propose_strategy", "propose_drawings"]),
    );
    for (const t of TOOL_DEFINITIONS) {
      expect(t.input_schema.type).toBe("object");
      expect(t.input_schema).not.toHaveProperty("$schema");
      expect(t.eager_input_streaming).toBe(true);
    }
  });
});

describe("executeTool", () => {
  it("rejects unknown tools and invalid input without calling the data source", async () => {
    expect((await executeTool("nope", {}, deps)).isError).toBe(true);
    const bad = await executeTool("get_klines", { symbol: "btc-usdt", interval: "7m" }, deps);
    expect(bad.isError).toBe(true);
    expect(bad.content).toMatch(/symbol/);
    expect(bad.content).toMatch(/interval/);
  });

  it("get_klines returns stats and CSV from the data source", async () => {
    const out = await executeTool("get_klines", { symbol: "btcusdt", interval: "1h", limit: 3 }, deps);
    expect(out.isError).toBeUndefined();
    const body = json(out.content);
    expect(body.symbol).toBe("BTCUSDT");
    expect(body.stats.bars).toBe(3);
    const lines = body.csv.split("\n");
    expect(lines[0]).toBe("time_utc,open,high,low,close,volume");
    expect(lines).toHaveLength(4);
    const last = makeCandles(2000).at(-1)!;
    expect(body.stats.close).toBeCloseTo(last.close, 4);
  });

  it("compute_indicators matches the indicator math on the same candles", async () => {
    const out = await executeTool(
      "compute_indicators",
      { symbol: "BTCUSDT", interval: "1h", indicators: [{ name: "rsi" }, { name: "sma", period: 50 }, { name: "macd" }], last: 3 },
      deps,
    );
    const body = json(out.content);
    const closes = makeCandles(2000).slice(-1000).map((c) => c.close);
    expect(body.indicators[0].indicator).toBe("RSI(14)");
    expect(body.indicators[0].values.value.at(-1)).toBeCloseTo(rsi(closes, 14).at(-1)!, 4);
    expect(body.indicators[1].values.value.at(-1)).toBeCloseTo(sma(closes, 50).at(-1)!, 4);
    expect(Object.keys(body.indicators[2].values)).toEqual(["macd", "signal", "histogram"]);
    expect(body.times).toHaveLength(3);
  });

  it("get_orderbook_summary computes spread, depth bands and walls", async () => {
    const body = json((await executeTool("get_orderbook_summary", { symbol: "BTCUSDT" }, deps)).content);
    expect(body.bestBid).toBe(99.9);
    expect(body.bestAsk).toBe(100.1);
    expect(body.spreadBps).toBeCloseTo(20, 5);
    // Within 1% of mid 100: bids >= 99 → 99.9*5 + 99.5*40; asks <= 101 → 100.1*4 + 100.6*8.
    expect(body.depth["1%"].bidNotional).toBeCloseTo(99.9 * 5 + 99.5 * 40, 4);
    expect(body.depth["1%"].askNotional).toBeCloseTo(100.1 * 4 + 100.6 * 8, 4);
    expect(body.bidWalls[0].price).toBe(97);
  });

  it("get_funding_oi reports unavailable pairs and annualizes funding", async () => {
    const ok = json((await executeTool("get_funding_oi", { symbol: "BTCUSDT" }, deps)).content);
    expect(ok.fundingRatePct).toBeCloseTo(0.01, 8);
    expect(ok.fundingRateAnnualizedPct).toBeCloseTo(10.95, 6);
    const none = await executeTool("get_funding_oi", { symbol: "FOOUSDT" }, { market: fakeMarket({ fundingOi: async () => null }) });
    expect(json(none.content).available).toBe(false);
  });

  it("get_funding_oi stamps Binance as the source and uses the perp's real funding interval", async () => {
    const hourly = fakeMarket({ fundingOi: async () => ({ pair: "ETHUSDT", intervalHours: 4, markPrice: 10, indexPrice: 10, fundingRate: 0.0001, nextFundingTime: 0, openInterest: 1 }) });
    const ok = json((await executeTool("get_funding_oi", { symbol: "BINANCE:ETHUSDT.P" }, { market: { ...hourly, feed: (s) => ({ source: s.startsWith("BINANCE:") ? "binance" : "other", feed: "live", delaySec: 0, asOf: 0 }) } })).content);
    expect(ok.binanceSymbol).toBe("BINANCE:ETHUSDT.P");
    expect(ok.data.source).toBe("binance");
    expect(ok.fundingIntervalHours).toBe(4);
    expect(ok.fundingRateAnnualizedPct).toBeCloseTo(0.01 * 6 * 365, 6);
    expect(ok.note).toMatch(/every 4h/);
  });

  it("get_funding_oi refuses markets on other venues instead of passing Binance numbers off as theirs", async () => {
    let asked = false;
    let checked = 0;
    const market = fakeMarket({
      fundingOi: async () => {
        asked = true;
        return null;
      },
    });
    for (const symbol of ["OKX:ETHUSDT.P", "BYBIT:XUSDT.P"]) {
      const out = await executeTool("get_funding_oi", { symbol }, { market });
      if (out.isError) continue; // a venue this build does not know at all is refused by the schema
      const body = json(out.content);
      expect(body.available, symbol).toBe(false);
      expect(body.reason).toMatch(/only available for Binance/);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    expect(asked).toBe(false);
  });

  it("run_backtest uses the shared engine and validates the spec", async () => {
    const out = await executeTool("run_backtest", { symbol: "BTCUSDT", interval: "1h", bars: 500, spec: SPEC }, deps);
    const body = json(out.content);
    const expected = runBacktest(makeCandles(2000).slice(-500), SPEC).stats;
    expect(body.stats.trades).toBe(expected.trades);
    expect(body.stats.netProfitPct).toBeCloseTo(expected.netProfitPct, 4);
    expect(body.tested.bars).toBe(500);

    const bad = await executeTool("run_backtest", { symbol: "BTCUSDT", interval: "1h", spec: { ...SPEC, params: { type: "ema", fast: 30, slow: 10 } } }, deps);
    expect(bad.isError).toBe(true);
    expect(bad.content).toMatch(/fast period must be below slow/);
  });

  it("reports data source failures as tool errors", async () => {
    const failing = { market: fakeMarket({ klines: async () => Promise.reject(new Error("Binance 418")) }) };
    const out = await executeTool("get_klines", { symbol: "BTCUSDT", interval: "1h" }, failing);
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/Binance 418/);
  });

  it("propose_alert and propose_strategy return validated proposals", async () => {
    const alert = await executeTool("propose_alert", { symbol: "ethusdt", price: 4000, direction: "above", note: "Range high" }, deps);
    expect(alert.proposal).toEqual({ kind: "alert", data: { symbol: "ETHUSDT", price: 4000, direction: "above", note: "Range high" } });
    expect((await executeTool("propose_alert", { symbol: "ETHUSDT", price: -1, direction: "above" }, deps)).isError).toBe(true);

    const { version: _omit, ...withoutVersion } = SPEC;
    const strategy = await executeTool("propose_strategy", { spec: withoutVersion }, deps);
    expect(strategy.proposal?.kind).toBe("strategy");
    expect(strategy.proposal?.data).toEqual(SPEC); // version defaults to 1
  });

  it("propose_drawings validates kinds and point counts (ai-15)", async () => {
    const input = {
      symbol: "btcusdt",
      title: "Key levels",
      drawings: [
        { kind: "hline", points: [{ time: 1_700_000_000, price: 105_000 }], label: "Support" },
        { kind: "trend", points: [{ time: 1_700_000_000, price: 100_000 }, { time: 1_700_360_000, price: 104_000 }] },
      ],
    };
    const ok = await executeTool("propose_drawings", input, deps);
    expect(ok.isError).toBeFalsy();
    expect(ok.proposal?.kind).toBe("drawings");
    expect(ok.proposal?.data).toMatchObject({ symbol: "BTCUSDT", title: "Key levels" });
    expect(JSON.parse(ok.content)).toMatchObject({ status: "proposed", count: 2 });

    const bad = (patch: object) => executeTool("propose_drawings", { ...input, ...patch }, deps);
    // A trend line needs two points, an hline one.
    expect((await bad({ drawings: [{ kind: "trend", points: [{ time: 1, price: 1 }] }] })).isError).toBe(true);
    expect((await bad({ drawings: [{ kind: "hline", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }] }] })).isError).toBe(true);
    // Unknown kinds, negative prices, empty and oversized sets are rejected.
    expect((await bad({ drawings: [{ kind: "pitchfork", points: [{ time: 1, price: 1 }] }] })).isError).toBe(true);
    expect((await bad({ drawings: [{ kind: "hline", points: [{ time: 1, price: -5 }] }] })).isError).toBe(true);
    expect((await bad({ drawings: [] })).isError).toBe(true);
    expect((await bad({ drawings: Array.from({ length: 9 }, () => input.drawings[0]) })).isError).toBe(true);
  });
});

describe("strategySpecSchema", () => {
  it("accepts each strategy kind", () => {
    const base = { name: "x", direction: "both", sizePct: 50, feePct: 0.1, stopPct: 2, takePct: 4 } as const;
    expect(strategySpecSchema.safeParse({ ...base, strategy: "rsiReversion", params: { period: 14, oversold: 30, overbought: 70 } }).success).toBe(true);
    expect(strategySpecSchema.safeParse({ ...base, strategy: "macdCross", params: { fast: 12, slow: 26, signal: 9 } }).success).toBe(true);
    expect(strategySpecSchema.safeParse({ ...base, strategy: "bbReversion", params: { period: 20, mult: 2 } }).success).toBe(true);
    expect(strategySpecSchema.safeParse({ ...base, strategy: "grid", params: {} }).success).toBe(false);
  });
});

describe("data freshness in tool outputs (data-lic-2b)", () => {
  it("stamps market data with its source, feed and time, live by default", async () => {
    const body = json((await executeTool("get_klines", { symbol: "BTCUSDT", interval: "1h", limit: 3 }, deps)).content);
    expect(body.data).toMatchObject({ source: "binance", feed: "live", delaySec: 0 });
    expect(Date.parse(body.data.asOf)).not.toBeNaN();
    expect(body.data.warning).toBeUndefined();
  });

  it("warns the model whenever the numbers are not live", async () => {
    const delayed = { market: fakeMarket({ feed: () => ({ source: "nsevendor", feed: "delayed", delaySec: 900, asOf: Date.UTC(2026, 10, 23, 5) }) }) };
    const calls: [string, unknown][] = [
      ["get_klines", { symbol: "BTCUSDT", interval: "1h", limit: 3 }],
      ["compute_indicators", { symbol: "BTCUSDT", interval: "1h", indicators: [{ name: "rsi" }] }],
      ["get_orderbook_summary", { symbol: "BTCUSDT" }],
    ];
    for (const [name, input] of calls) {
      const body = json((await executeTool(name, input, delayed)).content);
      expect(body.data).toEqual({
        source: "nsevendor",
        feed: "delayed",
        delaySec: 900,
        asOf: "2026-11-23T05:00:00.000Z",
        warning: "Not live: delayed 15 min. Say so whenever you quote these numbers.",
      });
    }
  });

  it("accepts any served market id and refuses ids its venue would reject", async () => {
    expect((await executeTool("get_klines", { symbol: "BINANCE:BTCUSDT.P", interval: "1h", limit: 3 }, deps)).isError).toBeUndefined();
    const bad = await executeTool("get_klines", { symbol: "BINANCE:BTC-USDT", interval: "1h" }, deps);
    expect(bad.isError).toBe(true);
    expect(bad.content).toMatch(/market this server has data for/);
  });
});
