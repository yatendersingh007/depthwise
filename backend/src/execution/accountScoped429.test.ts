import { describe, expect, it } from "vitest";
import { SpotClient } from "./binance.js";
import { ExchangeWeight } from "./weight.js";

/** Security validation lead 2: one account's order-rate 429 (-1015) must not pause the whole environment. */
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const order = { symbol: "BTCUSDT", orderId: 1, clientOrderId: "c", side: "BUY", type: "LIMIT", status: "NEW", timeInForce: "GTC", price: "1", origQty: "1", executedQty: "0", cummulativeQuoteQty: "0" };

/** Fake Binance: user A's key hits the per-account order rate (429 / -1015); any other key is fine. */
function fake(globalBan?: { status: number; body: unknown }) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = (init?.headers as Record<string, string> | undefined)?.["X-MBX-APIKEY"];
    if (url.pathname === "/api/v3/time") return json(200, { serverTime: Date.now() });
    if (globalBan && key === "ipbanned") return json(globalBan.status, globalBan.body, { "retry-after": "10" });
    if (key === "A") return json(429, { code: -1015, msg: "Too many new orders" }, { "retry-after": "10" });
    if (url.pathname === "/api/v3/openOrders" && init?.method !== "DELETE") return json(200, [order]);
    return json(200, order);
  }) as typeof fetch;
}

const mk = (weight: ExchangeWeight, apiKey: string, impl: typeof fetch) =>
  new SpotClient({ rest: "https://fake-acct429.example.test", credentials: { apiKey, apiSecret: "s" }, recvWindowMs: 5000, timeoutMs: 1000, fetch: impl, weight });

const place = { symbol: "BTCUSDT", side: "BUY", type: "LIMIT", quantity: "1", price: "1", timeInForce: "GTC" } as never;

describe("account scoped 429 on the shared exchange weight guard", () => {
  it("does not stop user B's order, cancel or kill switch read after user A hit -1015", async () => {
    const weight = new ExchangeWeight();
    const impl = fake();
    const a = mk(weight, "A", impl);
    const b = mk(weight, "B", impl);
    await expect(a.newOrder(place)).rejects.toMatchObject({ kind: "rate_limit", code: -1015 });
    expect(weight.readsAvailable).toBe(true);
    await expect(b.newOrder(place)).resolves.toMatchObject({ orderId: 1 });
    await expect(b.cancelOrder("BTCUSDT", "c")).resolves.toBeDefined();
    await expect(b.openOrders(undefined, true)).resolves.toBeDefined();
  });

  it("still pauses everyone after an IP level 429 without -1015 and after a 418", async () => {
    for (const [status, body] of [[429, { code: -1003, msg: "Too many requests" }], [418, { code: -1003, msg: "banned" }], [429, undefined]] as const) {
      const weight = new ExchangeWeight();
      const impl = fake({ status, body });
      await expect(mk(weight, "ipbanned", impl).newOrder(place)).rejects.toMatchObject({ kind: "rate_limit" });
      await expect(mk(weight, "B", impl).newOrder(place)).rejects.toMatchObject({ kind: "rate_limit", retryAfterMs: expect.any(Number) });
    }
  });
});
