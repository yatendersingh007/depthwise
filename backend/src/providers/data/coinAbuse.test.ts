import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { RateBudget } from "../budget.js";
import { CoinalyzeProvider } from "../coinalyze/index.js";
import { fakeFetch, freshBudgets, memorySnapshots } from "./fakeFetch.js";
import { dataRouter } from "./routes.js";
import { createDataServices } from "./services.js";

afterEach(() => {
  delete process.env.COINALYZE_API_KEY;
});

const article = { articles: [{ url: "https://n.example/1", title: "News", seendate: "20261121T000000Z", domain: "n.example" }] };

async function serve(app: express.Express) {
  const srv: Server = createServer(app);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/data`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

describe("coin routes: uncached lookups are what cost the shared sources", () => {
  it("lets one IP start only a few GDELT lookups a minute, so it cannot keep the shared queue full", async () => {
    const f = fakeFetch({ "gdeltproject.org": { body: article } });
    // The real queue spaces calls 5 s apart; this test only counts calls, so it does not wait.
    const services = createDataServices({ fetch: f.fetch, budget: freshBudgets(), snapshots: memorySnapshots(), sleep: async () => {} } as never);
    const app = express();
    app.use("/api/data", dataRouter(services));
    const srv = await serve(app);
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 30; i++) statuses.push((await fetch(`${srv.url}/news?base=JUNK${i}`)).status);
      const gdelt = f.calls.filter((c) => c.url.includes("gdeltproject.org")).length;
      // GDELT drains about 12 a minute for everyone; one visitor may start far fewer than that.
      expect(gdelt).toBeLessThanOrEqual(6);
      expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(24);
    } finally {
      await srv.close();
    }
  });

  it("does not charge cached coins that budget, so browsing known coins still works", async () => {
    const f = fakeFetch({ "gdeltproject.org": { body: article } });
    const services = createDataServices({ fetch: f.fetch, budget: freshBudgets(), snapshots: memorySnapshots(), sleep: async () => {} } as never);
    const app = express();
    app.use("/api/data", dataRouter(services));
    const srv = await serve(app);
    try {
      for (let i = 0; i < 20; i++) expect((await fetch(`${srv.url}/news?base=SOL`)).status).toBe(200);
      expect(f.calls.filter((c) => c.url.includes("gdeltproject.org"))).toHaveLength(1);
    } finally {
      await srv.close();
    }
  });
});

describe("Coinalyze aggregate cache", () => {
  const COINS = Array.from({ length: 70 }, (_, i) => `COIN${i}`);
  const markets = [
    { symbol: "BTCUSDT_PERP.A", exchange: "A", base_asset: "BTC", quote_asset: "USDT", is_perpetual: true },
    ...COINS.map((c) => ({ symbol: `${c}USDT_PERP.A`, exchange: "A", base_asset: c, quote_asset: "USDT", is_perpetual: true })),
  ];
  const routes = () =>
    fakeFetch({
      "/future-markets": { body: markets },
      "/exchanges": { body: [{ name: "Binance", code: "A" }] },
      "/open-interest": (url) => ({ body: decodeURIComponent(url.split("symbols=")[1].split("&")[0]).split(",").map((s) => ({ symbol: s, value: 1e9, update: 1_700_000_000_000 })) }),
      "/funding-rate": (url) => ({ body: decodeURIComponent(url.split("symbols=")[1].split("&")[0]).split(",").map((s) => ({ symbol: s, value: 0.01 })) }),
      "/liquidation-history": { body: [] },
    });
  /** The test is about the cache, not the budget. */
  const roomy = () => new RateBudget("Coinalyze", { perMinute: 1_000_000 });
  const oiCalls = (f: ReturnType<typeof routes>, coin: string) => f.calls.filter((c) => c.url.includes("/open-interest") && c.url.includes(`${coin}USDT`)).length;

  it("keeps the recorded coins cached while made-up tickers are asked about", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    const f = routes();
    const p = new CoinalyzeProvider({ fetch: f.fetch, budget: roomy });
    await p.aggregate("BTC");
    for (let i = 0; i < 80; i++) expect((await p.aggregate(`NOPE${i}`)).data.venues).toEqual([]);
    await p.aggregate("BTC");
    expect(oiCalls(f, "BTC")).toBe(1);
  });

  it("keeps the recorded coins cached while many real coins are asked about", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    const f = routes();
    const p = new CoinalyzeProvider({ fetch: f.fetch, budget: roomy });
    await p.aggregate("BTC");
    for (const c of COINS) await p.aggregate(c);
    await p.aggregate("BTC");
    expect(oiCalls(f, "BTC")).toBe(1);
  });

  it("reports whether a coin is cached, so the route can charge only fresh lookups", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    const p = new CoinalyzeProvider({ fetch: routes().fetch, budget: freshBudgets() });
    expect(p.isCached("COIN1")).toBe(false);
    await p.aggregate("COIN1");
    expect(p.isCached("COIN1")).toBe(true);
  });
});
