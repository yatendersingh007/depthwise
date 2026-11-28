import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeFetch, freshBudgets, memorySnapshots } from "../data/fakeFetch.js";
import { aggregate, CoinalyzeProvider, MAX_MARKETS, pickMarkets, recordList, startCoinalyzeRecorder, type CoinalyzeMarket } from "./index.js";

const EXCHANGES = [
  { name: "Binance", code: "A" },
  { name: "Bybit", code: "6" },
  { name: "OKX", code: "3" },
  { name: "Deribit", code: "2" },
];

const m = (symbol: string, exchange: string, base: string, quote: string, perp = true): CoinalyzeMarket => ({ symbol, exchange, base_asset: base, quote_asset: quote, is_perpetual: perp });

const MARKETS = [
  m("BTCUSD_PERP.A", "A", "BTC", "USD"),
  m("BTCUSDT_PERP.A", "A", "BTC", "USDT"),
  m("BTCUSDT.6", "6", "BTC", "USDT"),
  m("BTC-USDT-SWAP.3", "3", "BTC", "USDT"),
  m("BTC-PERPETUAL.2", "2", "BTC", "USD"),
  m("BTCUSDT_241227.A", "A", "BTC", "USDT", false),
  m("ETHUSDT_PERP.A", "A", "ETH", "USDT"),
];

afterEach(() => {
  delete process.env.COINALYZE_API_KEY;
  vi.useRealTimers();
});

describe("market choice", () => {
  it("takes one perpetual per venue, USDT first, best-known venues first", () => {
    const picked = pickMarkets(MARKETS, EXCHANGES, "BTC");
    expect(picked.map((p) => p.market.symbol)).toEqual(["BTCUSDT_PERP.A", "BTCUSDT.6", "BTC-USDT-SWAP.3", "BTC-PERPETUAL.2"]);
    expect(picked.map((p) => p.venue)).toEqual(["Binance", "Bybit", "OKX", "Deribit"]);
    expect(pickMarkets(MARKETS, EXCHANGES, "BTC", 2)).toHaveLength(2);
    expect(pickMarkets(MARKETS, EXCHANGES, "DOGE")).toEqual([]);
  });
});

describe("aggregation", () => {
  it("sums open interest and liquidations and weights funding by open interest (percent → fraction)", () => {
    const picked = pickMarkets(MARKETS, EXCHANGES, "BTC").slice(0, 2);
    const agg = aggregate(
      "BTC",
      picked,
      [
        { symbol: "BTCUSDT_PERP.A", value: 30e9 },
        { symbol: "BTCUSDT.6", value: 10e9 },
      ],
      [
        { symbol: "BTCUSDT_PERP.A", value: 0.01 },
        { symbol: "BTCUSDT.6", value: 0.03 },
      ],
      [
        { symbol: "BTCUSDT_PERP.A", history: [{ t: 1, l: 1e6, s: 2e6 }, { t: 2, l: 3e6, s: 0 }] },
        { symbol: "BTCUSDT.6", history: [{ t: 1, l: 5e5, s: 5e5 }] },
      ],
    );
    expect(agg.openInterestUsd).toBe(40e9);
    expect(agg.fundingRateWeighted).toBeCloseTo((0.0001 * 30 + 0.0003 * 10) / 40, 10);
    expect(agg.liquidatedLongsUsd24h).toBe(4.5e6);
    expect(agg.liquidatedShortsUsd24h).toBe(2.5e6);
    expect(agg.venues[0]).toMatchObject({ venue: "Binance", fundingRate: 0.0001 });
  });

  it("reads Coinalyze's funding value as percent: a live BTCUSDT_PERP.A answer matches Binance's settled rate", () => {
    // Live check 2026-11-29: Coinalyze /funding-rate and /funding-rate-history gave 0.003174, and
    // Binance fapi /fundingRate for the same 08:00 UTC settlement gave "0.00003174" (a fraction).
    const picked = pickMarkets(MARKETS, EXCHANGES, "BTC").slice(0, 1);
    const live = [{ symbol: "BTCUSDT_PERP.A", value: 0.003174, update: 1795895116951 }];
    const agg = aggregate("BTC", picked, [{ symbol: "BTCUSDT_PERP.A", value: 5854272723.605901 }], live, []);
    expect(agg.venues[0].fundingRate).toBeCloseTo(0.00003174, 10);
    expect(agg.fundingRateWeighted).toBeCloseTo(0.00003174, 10);
  });

  it("reports nulls rather than zeros when a venue sent nothing", () => {
    const agg = aggregate("BTC", pickMarkets(MARKETS, EXCHANGES, "BTC").slice(0, 1), [], [], []);
    expect(agg).toMatchObject({ openInterestUsd: null, fundingRateWeighted: null, liquidatedLongsUsd24h: null });
  });
});

describe("CoinalyzeProvider", () => {
  const routes = () =>
    fakeFetch({
      "/future-markets": { body: MARKETS },
      "/exchanges": { body: EXCHANGES },
      "/open-interest": (url) => ({ body: decodeURIComponent(url.split("symbols=")[1].split("&")[0]).split(",").map((s) => ({ symbol: s, value: 1e9, update: 1_700_000_000_000 })) }),
      "/funding-rate": (url) => ({ body: decodeURIComponent(url.split("symbols=")[1].split("&")[0]).split(",").map((s) => ({ symbol: s, value: 0.01 })) }),
      "/liquidation-history": { body: [{ symbol: "BTCUSDT_PERP.A", history: [{ t: 1, l: 100, s: 50 }] }] },
    });

  it("needs COINALYZE_API_KEY and sends it as a header", async () => {
    const f = routes();
    const p = new CoinalyzeProvider({ fetch: f.fetch, budget: freshBudgets() });
    await expect(p.aggregate("BTC")).rejects.toMatchObject({ code: "source_no_key" });
    process.env.COINALYZE_API_KEY = "cz";
    const got = await p.aggregate("btc");
    expect(got.data.base).toBe("BTC");
    expect(got.data.openInterestUsd).toBe(4e9);
    expect(got.asOf).toBe(1_700_000_000_000);
    expect(f.calls.every((c) => c.headers.api_key === "cz")).toBe(true);
  });

  it("spends one budget unit per symbol and stays inside 40 a minute", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    const budgets = freshBudgets(() => 0);
    const p = new CoinalyzeProvider({ fetch: routes().fetch, now: () => 0, budget: budgets });
    await p.aggregate("BTC");
    const used = budgets({ budget: { name: "Coinalyze", limits: { perMinute: 40 } }, id: "coinalyze" } as never).used();
    // 2 catalog calls + 3 endpoints × 4 BTC perpetuals.
    expect(used).toBe(2 + 3 * 4);
    expect(3 * MAX_MARKETS + 2).toBeLessThanOrEqual(40);
  });

  it("stores each fresh aggregate as a snapshot and reads the history back oldest first", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    let t = Date.parse("2026-11-21T00:00:00Z");
    const snapshots = memorySnapshots();
    const p = new CoinalyzeProvider({ fetch: routes().fetch, now: () => t, budget: freshBudgets(() => t), snapshots });
    await p.aggregate("BTC");
    t += 6 * 60_000;
    await p.aggregate("BTC");
    const hist = p.history("BTC", 0);
    expect(hist).toHaveLength(2);
    expect(hist[0].time).toBeLessThan(hist[1].time);
    expect(hist[0].openInterestUsd).toBe(4e9);
  });

  it("never stores the empty answer for a coin with no perpetual (anyone can ask for any base)", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    const snapshots = memorySnapshots();
    const p = new CoinalyzeProvider({ fetch: routes().fetch, budget: freshBudgets(), snapshots });
    const got = await p.aggregate("AAAB");
    expect(got.data.venues).toEqual([]);
    expect(snapshots.rows).toEqual([]);
  });

  it("the recorder refreshes listed coins in the background only while the key is set", async () => {
    vi.useFakeTimers();
    const provider = { aggregate: vi.fn(async () => ({}) as never) };
    const stop = startCoinalyzeRecorder(provider as never, ["BTC", "ETH"], 2 * 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(provider.aggregate).not.toHaveBeenCalled();
    process.env.COINALYZE_API_KEY = "cz";
    await vi.advanceTimersByTimeAsync(120_000);
    expect(provider.aggregate.mock.calls).toEqual([
      ["BTC", "background"],
      ["ETH", "background"],
    ]);
    stop();
  });

  it("reads COINALYZE_RECORD", () => {
    expect(recordList(undefined)).toEqual(["BTC", "ETH"]);
    expect(recordList("off")).toEqual([]);
    expect(recordList("sol, xrp,bad!")).toEqual(["SOL", "XRP"]);
  });
});
