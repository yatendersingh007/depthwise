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
  let rejectNextReplace = false;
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
      case "DELETE /api/v3/order": {
        const id = params.get("origClientOrderId")!;
        const order = orders.get(id);
        if (!order || order.status !== "NEW") return json(400, { code: -2011, msg: "Unknown order sent." });
        order.status = "CANCELED";
        return json(200, { ...order, origClientOrderId: id, clientOrderId: `cancel-${id}` });
      }
      case "GET /api/v3/allOrders":
        return json(
          200,
          [...orders.values()].filter((o) => o.symbol === params.get("symbol")).slice(0, Number(params.get("limit") ?? 500)),
        );
      case "POST /api/v3/order/cancelReplace": {
        const old = orders.get(params.get("cancelOrigClientOrderId")!);
        if (!old || old.status !== "NEW") return json(400, { code: -2013, msg: "Order does not exist." });
        old.status = "CANCELED";
        if (rejectNextReplace) {
          rejectNextReplace = false;
          return json(409, { code: -2021, msg: "Order cancel-replace partially failed.", data: { cancelResult: "SUCCESS", newOrderResult: "FAILURE", newOrderResponse: { code: -2010, msg: "Account has insufficient balance for requested action." } } });
        }
        const id = params.get("newClientOrderId")!;
        const fresh = { ...old, orderId: nextId++, clientOrderId: id, status: "NEW", price: params.get("price") ?? "0", stopPrice: params.get("stopPrice") ?? "0", origQty: params.get("quantity"), transactTime: Date.now() };
        orders.set(id, fresh);
        return json(200, { cancelResult: "SUCCESS", newOrderResult: "SUCCESS", newOrderResponse: fresh });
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
    rejectNextReplace: () => void (rejectNextReplace = true),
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

/** Routes the first suite leaves out: key removal, filters, history, replace and single cancel. */
describe("execution API: keys, rules, history, replace and cancel", () => {
  const ORDER_ROUTES: [string, string, object?][] = [
    ["DELETE", "/api/execution/keys/some-id"],
    ["GET", "/api/execution/rules?symbol=BTCUSDT"],
    ["GET", "/api/execution/orders/history?symbol=BTCUSDT"],
    ["POST", "/api/execution/orders/replace", { symbol: "BTCUSDT", clientOrderId: "a", newClientOrderId: "b", price: "1" }],
    ["DELETE", "/api/execution/orders/BTCUSDT/abc-1"],
  ];

  it("requires sign-in on every one of them", async () => {
    await mount();
    const anon = new TestClient(base);
    for (const [method, path, body] of ORDER_ROUTES) {
      const res = await anon.request(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  describe("DELETE /keys/:id", () => {
    it("removes the user's key (204) and the status no longer lists it", async () => {
      await mount();
      const saved = await connect();
      expect((await c.get("/api/execution/status")).body.keys).toHaveLength(1);
      const res = await c.del(`/api/execution/keys/${saved.body.id}`);
      expect(res.status).toBe(204);
      expect((await c.get("/api/execution/status")).body.keys).toEqual([]);
      expect((await c.get("/api/execution/account")).body.code).toBe("no_key");
    });

    it("answers 404 for an unknown id and for another user's key, and leaves that key in place", async () => {
      await mount();
      const saved = await connect();
      expect((await c.del("/api/execution/keys/does-not-exist")).status).toBe(404);
      const other = new TestClient(base);
      const session = app.client();
      await session.register("other@example.com");
      other.cookie = session.cookie;
      const res = await other.del(`/api/execution/keys/${saved.body.id}`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Key not found" });
      expect((await c.get("/api/execution/status")).body.keys).toHaveLength(1);
    });

    it("drops back to testnet when the deleted key is the live one in use", async () => {
      await mount({ allowLive: true });
      const live = await c.post("/api/execution/keys", { environment: "live", apiKey: API_KEY, apiSecret: API_SECRET });
      expect(live.status).toBe(201);
      expect((await c.put("/api/execution/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE })).body.mode).toBe("live");
      expect((await c.del(`/api/execution/keys/${live.body.id}`)).status).toBe(204);
      expect((await c.get("/api/execution/status")).body).toMatchObject({ mode: "testnet", keys: [] });
    });
  });

  describe("GET /rules", () => {
    it("answers 400 for a missing or malformed symbol before asking the exchange", async () => {
      await mount();
      await connect();
      const before = binance.calls.length;
      for (const q of ["", "?symbol=", "?symbol=btcusdt", "?symbol=BTC-USDT", "?symbol=B"]) {
        const res = await c.get(`/api/execution/rules${q}`);
        expect(res.status, q).toBe(400);
        expect(res.body.issues).toBeInstanceOf(Array);
      }
      expect((await c.get("/api/execution/rules?symbol=btcusdt")).body.error).toBe("Invalid symbol");
      expect(binance.calls).toHaveLength(before);
    });

    it("answers 409 no_key until a key is connected", async () => {
      await mount();
      const res = await c.get("/api/execution/rules?symbol=BTCUSDT");
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("no_key");
    });

    it("serves the tick, step and notional filters of the symbol", async () => {
      await mount();
      await connect();
      const res = await c.get("/api/execution/rules?symbol=BTCUSDT");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", tickSize: "0.01", stepSize: "0.00001", minQty: "0.00001" });
    });

    it("maps a symbol the exchange does not list to 422 with its code", async () => {
      await mount();
      await connect();
      const res = await c.get("/api/execution/rules?symbol=NOPEUSDT");
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: "rejected", exchangeCode: -1121 });
      expect(res.body.error).toMatch(/Unknown symbol NOPEUSDT/);
    });
  });

  describe("GET /orders/history", () => {
    it("answers 400 for a missing symbol or a limit outside 1..500", async () => {
      await mount();
      await connect();
      for (const q of ["", "?symbol=btcusdt", "?symbol=BTCUSDT&limit=0", "?symbol=BTCUSDT&limit=501", "?symbol=BTCUSDT&limit=abc", "?symbol=BTCUSDT&limit=1.5"]) {
        const res = await c.get(`/api/execution/orders/history${q}`);
        expect(res.status, q).toBe(400);
        expect(res.body.issues).toBeInstanceOf(Array);
      }
      expect(binance.calls.some((x) => x.path === "/api/v3/allOrders")).toBe(false);
    });

    it("answers 409 no_key without a connected key", async () => {
      await mount();
      expect((await c.get("/api/execution/orders/history?symbol=BTCUSDT")).body.code).toBe("no_key");
    });

    it("lists the symbol's orders newest first and defaults the limit to 100", async () => {
      await mount();
      await connect();
      await order("old-1");
      await order("new-1");
      binance.orders.get("old-1")!.transactTime = 1_000;
      binance.orders.get("new-1")!.transactTime = 2_000;
      const res = await c.get("/api/execution/orders/history?symbol=BTCUSDT");
      expect(res.status).toBe(200);
      expect(res.body.orders.map((o: { clientOrderId: string }) => o.clientOrderId)).toEqual(["new-1", "old-1"]);
      expect(res.body.orders[0]).toMatchObject({ symbol: "BTCUSDT", side: "BUY", type: "LIMIT", status: "NEW" });
      const sent = binance.calls.filter((x) => x.path === "/api/v3/allOrders");
      expect(sent[0].params.get("limit")).toBe("100");
      await c.get("/api/execution/orders/history?symbol=BTCUSDT&limit=1");
      expect(binance.calls.filter((x) => x.path === "/api/v3/allOrders")[1].params.get("limit")).toBe("1");
    });
  });

  describe("POST /orders/replace", () => {
    const replace = (body: object) => c.post("/api/execution/orders/replace", { symbol: "BTCUSDT", clientOrderId: "work-1", newClientOrderId: "work-2", price: "63000.555", ...body });

    it("answers 400 for a bad body: nothing to change, bad ids, bad numbers, bad symbol", async () => {
      await mount();
      await connect();
      const bad: object[] = [{ price: undefined }, { newClientOrderId: undefined }, { clientOrderId: "bad id!" }, { newClientOrderId: "x".repeat(37) }, { price: "-1" }, { price: "abc" }, { symbol: "btc" }];
      for (const b of bad) {
        const res = await replace(b);
        expect(res.status, JSON.stringify(b)).toBe(400);
        expect(res.body.issues).toBeInstanceOf(Array);
      }
      expect((await replace({ price: undefined })).body.error).toBe("Nothing to change");
      expect(binance.calls.some((x) => x.path === "/api/v3/order/cancelReplace")).toBe(false);
    });

    it("moves a working limit order: cancel-replace at the rounded price, old id cancelled, new id working", async () => {
      await mount();
      await connect();
      await order("work-1");
      const res = await replace({});
      expect(res.status).toBe(200);
      expect(res.body.order).toMatchObject({ clientOrderId: "work-2", status: "NEW", price: "63000.55", origQty: "0.00123" });
      expect(binance.orders.get("work-1")!.status).toBe("CANCELED");
      const sent = binance.calls.find((x) => x.path === "/api/v3/order/cancelReplace")!;
      expect(sent.params.get("cancelOrigClientOrderId")).toBe("work-1");
      expect(sent.params.get("cancelReplaceMode")).toBe("STOP_ON_FAILURE");
    });

    it("sends a replacement id at most once", async () => {
      await mount();
      await connect();
      await order("work-1");
      const first = await replace({});
      const again = await replace({});
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ replayed: true, order: { orderId: first.body.order.orderId } });
      expect(binance.calls.filter((x) => x.path === "/api/v3/order/cancelReplace")).toHaveLength(1);
    });

    it("answers 409 not_open for an order that already filled, and sends nothing", async () => {
      await mount();
      await connect();
      expect((await order("work-1", { kind: "market", price: undefined })).status).toBe(200);
      const res = await replace({});
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "not_open", error: "The order is already filled" });
      expect(binance.calls.some((x) => x.path === "/api/v3/order/cancelReplace")).toBe(false);
    });

    it("maps an unknown original order to 422 with the exchange code", async () => {
      await mount();
      await connect();
      const res = await replace({ clientOrderId: "never-sent" });
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: "rejected", exchangeCode: -2013 });
    });

    it("says the old order is gone when the replacement is rejected", async () => {
      await mount();
      await connect();
      await order("work-1");
      binance.rejectNextReplace();
      const res = await replace({});
      expect(res.status).toBe(422);
      expect(res.body.error).toBe("The original order was cancelled, but its replacement was rejected: Insufficient balance for this order");
    });

    it("asks for confirmation on mainnet before touching the exchange", async () => {
      await mount({ allowLive: true });
      await c.post("/api/execution/keys", { environment: "live", apiKey: API_KEY, apiSecret: API_SECRET });
      await c.put("/api/execution/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE });
      const res = await replace({});
      expect(res.status).toBe(428);
      expect(res.body.code).toBe("confirm_required");
      expect(binance.calls.some((x) => x.path === "/api/v3/order/cancelReplace")).toBe(false);
    });
  });

  describe("DELETE /orders/:symbol/:clientOrderId", () => {
    it("cancels one working order and answers it with the cancelled status and its own id", async () => {
      await mount();
      await connect();
      await order("keep-1");
      await order("drop-1");
      const res = await c.del("/api/execution/orders/BTCUSDT/drop-1");
      expect(res.status).toBe(200);
      expect(res.body.order).toMatchObject({ symbol: "BTCUSDT", clientOrderId: "drop-1", status: "CANCELED" });
      expect(binance.orders.get("keep-1")!.status).toBe("NEW");
      const open = await c.get("/api/execution/orders/open?symbol=BTCUSDT");
      expect(open.body.orders.map((o: { clientOrderId: string }) => o.clientOrderId)).toEqual(["keep-1"]);
    });

    it("answers 400 for a malformed symbol or client order id, without calling the exchange", async () => {
      await mount();
      await connect();
      const before = binance.calls.length;
      for (const path of ["/api/execution/orders/btcusdt/abc-1", "/api/execution/orders/BTCUSDT/bad.id", `/api/execution/orders/BTCUSDT/${"x".repeat(37)}`, "/api/execution/orders/B/abc-1"]) {
        const res = await c.del(path);
        expect(res.status, path).toBe(400);
        expect(res.body.issues).toBeInstanceOf(Array);
      }
      expect(binance.calls).toHaveLength(before);
    });

    it("maps an order the exchange cannot cancel to 422 with its code, and answers 409 without a key", async () => {
      await mount();
      expect((await c.del("/api/execution/orders/BTCUSDT/abc-1")).body.code).toBe("no_key");
      await connect();
      const res = await c.del("/api/execution/orders/BTCUSDT/never-sent");
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: "rejected", exchangeCode: -2011 });
    });
  });
});
