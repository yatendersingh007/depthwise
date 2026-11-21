import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestApp, TestClient } from "../test/harness.js";
import { settingsFromEnv, type ExecutionSettings } from "./config.js";
import { sign } from "./signing.js";
import { executionRouter } from "./routes.js";
import { ExecutionService, LIVE_CONFIRM_PHRASE } from "./service.js";

const API_KEY = "A".repeat(64);
const API_SECRET = "S".repeat(64);

const SYMBOL = {
  symbol: "BTCUSDT",
  status: "TRADING",
  baseAsset: "BTC",
  quoteAsset: "USDT",
  orderTypes: ["LIMIT", "MARKET", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT"],
  filters: [
    { filterType: "PRICE_FILTER", minPrice: "0.01", maxPrice: "1000000", tickSize: "0.01" },
    { filterType: "LOT_SIZE", minQty: "0.00001", maxQty: "9000", stepSize: "0.00001" },
    { filterType: "NOTIONAL", minNotional: "5", applyMinToMarket: true, maxNotional: "9000000", applyMaxToMarket: false },
  ],
};

/** A tiny in-memory Binance: enough REST to place, look up and cancel orders. */
function fakeBinance() {
  const orders = new Map<string, Record<string, unknown>>();
  const calls: { method: string; path: string; params: URLSearchParams }[] = [];
  let failNextOrder: "timeout" | "cut_off" | "insufficient" | null = null;
  let nextId = 1;

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const params = url.searchParams;
    calls.push({ method, path: url.pathname, params });
    if (params.has("signature")) {
      const unsigned = url.search.slice(1).replace(/&signature=[0-9a-f]+$/, "");
      if (sign(unsigned, API_SECRET) !== params.get("signature")) return json(400, { code: -1022, msg: "Signature for this request is not valid." });
      if ((init?.headers as Record<string, string>)["X-MBX-APIKEY"] !== API_KEY) return json(401, { code: -2015, msg: "Invalid API-key" });
    }
    switch (`${method} ${url.pathname}`) {
      case "GET /api/v3/time":
        return json(200, { serverTime: Date.now() });
      case "GET /api/v3/exchangeInfo":
        return json(200, { symbols: [SYMBOL] });
      case "GET /api/v3/ticker/price":
        return json(200, { symbol: "BTCUSDT", price: "65000.00" });
      case "GET /api/v3/account":
        return json(200, { canTrade: true, updateTime: 1, balances: [{ asset: "USDT", free: "1000.0", locked: "0.0" }] });
      case "POST /api/v3/order": {
        const id = params.get("newClientOrderId")!;
        const order = {
          symbol: params.get("symbol"),
          orderId: nextId++,
          clientOrderId: id,
          side: params.get("side"),
          type: params.get("type"),
          status: params.get("type") === "MARKET" ? "FILLED" : "NEW",
          timeInForce: params.get("timeInForce") ?? "GTC",
          price: params.get("price") ?? "0",
          stopPrice: params.get("stopPrice") ?? "0",
          origQty: params.get("quantity"),
          executedQty: "0",
          cummulativeQuoteQty: "0",
          transactTime: Date.now(),
        };
        const fail = failNextOrder;
        failNextOrder = null;
        if (fail === "insufficient") return json(400, { code: -2010, msg: "Account has insufficient balance for requested action." });
        orders.set(id, order);
        if (fail === "timeout") throw new TypeError("fetch failed");
        if (fail === "cut_off") {
          const body = new ReadableStream({ start: (ctl) => ctl.error(new DOMException("timed out", "TimeoutError")) });
          return new Response(body, { status: 200 });
        }
        return json(200, order);
      }
      case "GET /api/v3/order": {
        const order = orders.get(params.get("origClientOrderId")!);
        return order ? json(200, order) : json(400, { code: -2013, msg: "Order does not exist." });
      }
      case "GET /api/v3/openOrders":
        return json(200, [...orders.values()].filter((o) => o.status === "NEW" && (!params.has("symbol") || o.symbol === params.get("symbol"))));
      case "DELETE /api/v3/openOrders": {
        const open = [...orders.values()].filter((o) => o.status === "NEW" && o.symbol === params.get("symbol"));
        for (const o of open) o.status = "CANCELED";
        return json(200, open);
      }
      default:
        return json(404, { code: -1, msg: "not faked" });
    }
  }) as typeof fetch;

  return {
    impl,
    calls,
    orders,
    failNext: (mode: "timeout" | "cut_off" | "insufficient") => void (failNextOrder = mode),
    ordersSent: () => calls.filter((c) => c.method === "POST" && c.path === "/api/v3/order").length,
  };
}

let app: Awaited<ReturnType<typeof startTestApp>>;
let server: Server;
let base: string;
let binance: ReturnType<typeof fakeBinance>;
let c: TestClient;
let cookie = "";
let service: ExecutionService;

async function mount(overrides: Partial<ExecutionSettings> = {}) {
  binance = fakeBinance();
  service = new ExecutionService(app.ctx.db, { ...settingsFromEnv({}), encryptionSecret: "e".repeat(40), ...overrides }, binance.impl);
  const ex = express();
  ex.use("/api/execution", executionRouter(app.ctx, service));
  server = createServer(ex);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (!cookie) {
    const session = app.client();
    await session.register();
    cookie = session.cookie;
  }
  c = new TestClient(base);
  c.cookie = cookie;
}

beforeEach(async () => {
  app = await startTestApp();
  cookie = "";
});
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await app.close();
});

const connect = () => c.post("/api/execution/keys", { environment: "testnet", apiKey: API_KEY, apiSecret: API_SECRET });
const order = (clientOrderId: string, extra: object = {}) =>
  c.post("/api/execution/orders", { symbol: "BTCUSDT", side: "BUY", kind: "limit", quantity: "0.0012345", price: "64000.129", clientOrderId, ...extra });

describe("execution API", () => {
  it("requires sign-in", async () => {
    await mount();
    expect((await new TestClient(base).get("/api/execution/status")).status).toBe(401);
  });

  it("refuses to store keys without an encryption secret", async () => {
    await mount({ encryptionSecret: undefined });
    const res = await connect();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("encryption_unconfigured");
    expect((await c.get("/api/execution/status")).body).toMatchObject({ encryptionReady: false, keys: [] });
  });

  it("stores keys encrypted and only ever returns them masked", async () => {
    await mount();
    const res = await connect();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ environment: "testnet", maskedKey: "••••AAAA" });
    const status = await c.get("/api/execution/status");
    expect(JSON.stringify(status.body)).not.toContain(API_KEY);
    expect(JSON.stringify(status.body)).not.toContain(API_SECRET);
    const row = app.ctx.db.prepare("SELECT api_key_enc, api_secret_enc FROM api_keys").get() as Record<string, string>;
    expect(row.api_key_enc).not.toContain(API_KEY);
    expect(row.api_secret_enc).not.toContain(API_SECRET);
  });

  it("gates mainnet behind ALLOW_LIVE_TRADING and a typed confirmation", async () => {
    await mount();
    expect((await c.post("/api/execution/keys", { environment: "live", apiKey: API_KEY, apiSecret: API_SECRET })).body.code).toBe("live_disabled");
    expect((await c.put("/api/execution/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE })).status).toBe(403);
    await new Promise<void>((r) => server.close(() => r()));

    await mount({ allowLive: true });
    expect((await c.post("/api/execution/keys", { environment: "live", apiKey: API_KEY, apiSecret: API_SECRET })).status).toBe(201);
    expect((await c.put("/api/execution/mode", { mode: "live" })).body.code).toBe("confirm_required");
    expect((await c.put("/api/execution/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE })).body.mode).toBe("live");
    const unconfirmed = await order("live-1");
    expect(unconfirmed.status).toBe(428);
    expect(binance.ordersSent()).toBe(0);
    expect((await order("live-2", { confirmLive: true })).status).toBe(200);
  });

  it("rounds to the symbol filters before sending", async () => {
    await mount();
    await connect();
    const res = await order("abc-1");
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ clientOrderId: "abc-1", origQty: "0.00123", price: "64000.12", type: "LIMIT" });
    const tooSmall = await order("abc-2", { quantity: "0.00001" });
    expect(tooSmall.status).toBe(422);
    expect(tooSmall.body).toMatchObject({ code: "filter", field: "quantity" });
    expect(binance.ordersSent()).toBe(1);
  });

  it("sends a client order id at most once", async () => {
    await mount();
    await connect();
    const first = await order("dup-1");
    const again = await order("dup-1");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, order: { orderId: first.body.order.orderId } });
    expect(binance.ordersSent()).toBe(1);
  });

  it("recovers the order after a timeout instead of resending", async () => {
    await mount();
    await connect();
    binance.failNext("timeout");
    const res = await order("slow-1");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ recovered: true, order: { clientOrderId: "slow-1" } });
    await order("slow-1");
    expect(binance.ordersSent()).toBe(1);
  });

  it("keeps the id claimed when the response body is cut off after the order was accepted", async () => {
    await mount();
    await connect();
    binance.failNext("cut_off");
    const res = await order("cut-1", { kind: "market", price: undefined });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ recovered: true, order: { clientOrderId: "cut-1" } });
    expect((await order("cut-1", { kind: "market", price: undefined })).body).toMatchObject({ replayed: true });
    expect(binance.ordersSent()).toBe(1);
  });

  it("maps exchange rejections to readable errors", async () => {
    await mount();
    await connect();
    binance.failNext("insufficient");
    const res = await order("poor-1");
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: "Insufficient balance for this order", code: "rejected", exchangeCode: -2010 });
  });

  it("asks for a key before trading", async () => {
    await mount();
    const res = await c.get("/api/execution/account");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no_key");
  });

  it("throttles order requests per user", async () => {
    await mount();
    await connect();
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => order(`burst-${i}`)));
    const limited = results.filter((r) => r.status === 429);
    expect(limited).toHaveLength(2);
    expect(Number(limited[0].headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(binance.ordersSent()).toBe(10);
  });

  it("throttles signed reads per user but never the kill switch", async () => {
    await mount();
    await connect();
    const reads = await Promise.all(Array.from({ length: 61 }, () => c.get("/api/execution/orders/open?symbol=BTCUSDT")));
    expect(reads.filter((r) => r.status === 429)).toHaveLength(1);
    expect((await c.post("/api/execution/orders/cancel-all")).status).toBe(200);
  });

  it("refuses reads once Binance reports the server IP near its weight limit, keeping orders and cancel-all working", async () => {
    await mount();
    await connect();
    expect((await order("open-1")).status).toBe(200);
    service.weight.testnet.observe(200, "5000");
    const read = await c.get("/api/execution/account");
    expect(read.status).toBe(429);
    expect(read.body.code).toBe("rate_limit");
    expect(Number(read.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await order("open-2")).status).toBe(200);
    const killed = await c.post("/api/execution/orders/cancel-all");
    expect(killed.status).toBe(200);
    expect(killed.body.cancelled).toHaveLength(2);
  });
});
