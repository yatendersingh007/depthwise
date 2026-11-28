import { describe, expect, it } from "vitest";
import { SpotClient } from "./binance.js";
import { ExchangeError } from "./errors.js";
import { ExchangeWeight } from "./weight.js";

const BTC = {
  symbol: "BTCUSDT",
  status: "TRADING",
  baseAsset: "BTC",
  quoteAsset: "USDT",
  orderTypes: ["LIMIT", "MARKET"],
  filters: [
    { filterType: "PRICE_FILTER", minPrice: "0.01", maxPrice: "1000000", tickSize: "0.01" },
    { filterType: "LOT_SIZE", minQty: "0.00001", maxQty: "9000", stepSize: "0.00001" },
    { filterType: "NOTIONAL", minNotional: "5", applyMinToMarket: true, maxNotional: "9000000", applyMaxToMarket: false },
  ],
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake Binance REST that lists BTCUSDT only and answers -1121 for anything else, like the real exchangeInfo. */
function fakeExchange(opts: { listing?: boolean } = {}) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.pathname === "/api/v3/exchangeInfo") {
      const symbol = url.searchParams.get("symbol");
      if (symbol !== "BTCUSDT") return json(400, { code: -1121, msg: "Invalid symbol." });
      return json(200, { symbols: [BTC] });
    }
    if (url.pathname === "/api/v3/ticker/price" && !url.searchParams.has("symbol")) {
      return opts.listing === false ? json(503, { msg: "down" }) : json(200, [{ symbol: "BTCUSDT", price: "65000" }, { symbol: "ETHUSDT", price: "3000" }]);
    }
    return json(404, { code: -1, msg: "not faked" });
  }) as typeof fetch;
  return { impl, calls, exchangeInfoCalls: () => calls.filter((c) => c.startsWith("/api/v3/exchangeInfo")).length };
}

let n = 0;
/** A unique REST base per test keeps the module-level caches from leaking between tests. */
function client(ex: ReturnType<typeof fakeExchange>, weight = new ExchangeWeight()) {
  const rest = `https://fake-${++n}.example.test`;
  return { weight, spot: new SpotClient({ rest, credentials: { apiKey: "k", apiSecret: "s" }, recvWindowMs: 5000, timeoutMs: 1000, fetch: ex.impl, weight }) };
}

describe("exchangeInfo lookups for symbols the exchange does not list", () => {
  it("asks the exchange about the same unknown symbol at most once, then answers from a negative cache", async () => {
    const ex = fakeExchange({ listing: false });
    const { spot } = client(ex);
    for (let i = 0; i < 20; i++) {
      await expect(spot.rules("ZZZZZZ")).rejects.toMatchObject({ kind: "rejected", code: -1121 });
    }
    expect(ex.exchangeInfoCalls()).toBeLessThanOrEqual(1);
  });

  it("never sends a weighted exchangeInfo call for made-up symbols once the symbol list is known", async () => {
    const ex = fakeExchange();
    const { spot, weight } = client(ex);
    for (let i = 0; i < 100; i++) {
      const err = await spot.rules(`NOPE${i}USDT`).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ExchangeError);
      expect((err as ExchangeError).code).toBe(-1121);
    }
    expect(ex.exchangeInfoCalls()).toBe(0);
    // One shared listing, not one lookup per probe.
    expect(ex.calls.filter((c) => c.startsWith("/api/v3/ticker/price")).length).toBeLessThanOrEqual(1);
    expect(weight.readsAvailable).toBe(true);
  });

  it("still serves a listed symbol, and serves it from the rules cache afterwards", async () => {
    const ex = fakeExchange();
    const { spot } = client(ex);
    expect((await spot.rules("BTCUSDT")).symbol).toBe("BTCUSDT");
    await spot.rules("BTCUSDT");
    expect(ex.exchangeInfoCalls()).toBe(1);
  });

  it("fails open when the symbol list is unavailable, and does not retry the list on every call", async () => {
    const ex = fakeExchange({ listing: false });
    const { spot } = client(ex);
    expect((await spot.rules("BTCUSDT")).symbol).toBe("BTCUSDT");
    for (let i = 0; i < 10; i++) await spot.rules(`NOPE${i}USDT`).catch(() => undefined);
    expect(ex.calls.filter((c) => c.startsWith("/api/v3/ticker/price")).length).toBeLessThanOrEqual(1);
  });
});
