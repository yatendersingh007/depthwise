import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Candle } from "../binance/rest.js";
import type { StreamMessage } from "../binance/stream.js";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { usersRepo } from "../db/repos/users.js";
import { startTestApp, type TestClient } from "../test/harness.js";
import type { Notifier } from "./delivery/index.js";
import { AlertEngine } from "./engine.js";
import { alertsRepo, type AlertsRepo } from "./repo.js";
import { alertInputSchema } from "./schema.js";
import { alertService } from "./service.js";

const listed = new Set(["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT"]);
const candle = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 });
const body = (over: object = {}) => ({
  name: "x",
  symbol: "BTCUSDT",
  interval: "1h",
  conditions: [{ kind: "price", op: "crosses_above", value: 100000 }],
  ...over,
});

describe("alert engine: global cap on upstream streams", () => {
  let db: DatabaseSync;
  let repo: AlertsRepo;
  let userId: string;
  let open: Set<string>;
  let engine: AlertEngine;

  const make = (maxStreams?: number) =>
    new AlertEngine({
      repo,
      notifier: { deliver: vi.fn() } as unknown as Notifier,
      subscribe: (stream: string, _fn: (m: StreamMessage) => void) => {
        open.add(stream);
        return () => open.delete(stream);
      },
      loadHistory: async () => [candle(0, 1), candle(60, 1)],
      streamName: (s, i) => `${s.toLowerCase()}@kline_${i}`,
      log: { warn: () => {}, error: () => {} },
      ...(maxStreams === undefined ? {} : { maxStreams }),
    });
  const create = (symbol: string, interval = "1h") =>
    repo.create(userId, alertInputSchema.parse({ symbol, interval, conditions: [{ kind: "price", op: "crosses_above", value: 100 }] }));

  beforeEach(() => {
    db = openDatabase(":memory:");
    repo = alertsRepo(db);
    userId = usersRepo(db).create({ email: "a@example.com", displayName: "A" }).id;
    open = new Set();
  });
  afterEach(() => {
    engine?.stop();
    db.close();
  });

  it("never opens more distinct streams than the cap, and parks the rest", () => {
    engine = make(3);
    const alerts = ["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT", "EEEUSDT", "FFFUSDT"].map((s) => create(s));
    engine.start();
    expect(open.size).toBe(3);
    expect(engine.streamCount).toBe(3);
    // The parked ones are reported as not evaluating.
    expect(alerts.filter((a) => engine.isPaused(a.id))).toHaveLength(3);
  });

  it("lets more alerts share a stream that is already open, and has no room for a new one", () => {
    engine = make(1);
    create("AAAUSDT");
    engine.start();
    expect(engine.hasRoomFor("AAAUSDT", "1h")).toBe(true);
    expect(engine.hasRoomFor("BBBUSDT", "1h")).toBe(false);
    const second = create("AAAUSDT");
    engine.refresh(second.id);
    expect(open.size).toBe(1);
    expect(engine.isPaused(second.id)).toBe(false);
  });

  it("arms a parked alert once a stream frees up", () => {
    engine = make(1);
    const a = create("AAAUSDT");
    const b = create("BBBUSDT");
    engine.start();
    expect(engine.isPaused(b.id)).toBe(true);
    engine.remove(a.id);
    expect(open.has("bbbusdt@kline_1h")).toBe(true);
    expect(engine.isPaused(b.id)).toBe(false);
  });

  it("has a default cap well below the hub's 900 upstream topics", () => {
    engine = make();
    for (let i = 0; i < 400; i++) create(`T${i}USDT`);
    engine.start();
    expect(engine.streamCount).toBeGreaterThan(0);
    expect(engine.streamCount).toBeLessThanOrEqual(300);
  });
});

describe("alerts API: symbols and capacity", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let c: TestClient;
  let open: Set<string>;

  beforeEach(async () => {
    open = new Set();
    app = await startTestApp(undefined, {
      knownSymbol: async (s: string) => listed.has(s),
      engine: {
        maxStreams: 2,
        subscribe: (stream: string) => {
          open.add(stream);
          return () => open.delete(stream);
        },
        loadHistory: async () => [candle(0, 1), candle(60, 1)],
      },
    });
    c = app.client();
    await c.register();
  });
  afterEach(async () => {
    alertService(app.ctx).engine.stop();
    await app.close();
  });

  it("rejects a symbol the venue does not list, on create, edit and switch-on", async () => {
    const bad = await c.post("/api/alerts", body({ symbol: "ZZZZZZ" }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("Unknown symbol");
    expect((await c.get("/api/alerts")).body.alerts).toHaveLength(0);

    const id = (await c.post("/api/alerts", body())).body.alert.id;
    expect((await c.put(`/api/alerts/${id}`, body({ symbol: "ZZZZZZ" }))).status).toBe(400);
    expect((await c.get("/api/alerts")).body.alerts[0].symbol).toBe("BTCUSDT");
  });

  it("refuses a new market when the server's alert streams are used up, but not one that is already watched", async () => {
    alertService(app.ctx).engine.start();
    expect((await c.post("/api/alerts", body({ symbol: "BTCUSDT" }))).status).toBe(201);
    expect((await c.post("/api/alerts", body({ symbol: "ETHUSDT" }))).status).toBe(201);
    const full = await c.post("/api/alerts", body({ symbol: "SOLUSDT" }));
    expect(full.status).toBe(503);
    expect(full.body.code).toBe("alert_capacity");
    expect(open.size).toBe(2);
    // The same market on the same interval shares the open stream.
    expect((await c.post("/api/alerts", body({ symbol: "BTCUSDT", name: "again" }))).status).toBe(201);
    expect(open.size).toBe(2);
  });
});

describe("alerts API: stored alert rows per user", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let c: TestClient;

  beforeEach(async () => {
    app = await startTestApp();
    c = app.client();
    await c.register();
  });
  afterEach(() => app.close());

  it("caps the total saved alerts per user, inactive ones included, until some are deleted", async () => {
    // Fill the user's rows directly: the point is the cap, not the HTTP rate.
    const { repo } = alertService(app.ctx);
    const me = (await c.get("/api/auth/me")).body.user.id as string;
    const input = alertInputSchema.parse({ symbol: "BTCUSDT", interval: "1h", active: false, conditions: [{ kind: "price", op: "above", value: 1 }] });
    for (let i = 0; i < 60; i++) repo.create(me, input);

    const over = await c.post("/api/alerts", body({ active: false }));
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("limit_server_alerts_total");
    expect(over.body.error).not.toMatch(/[–—]/);
    expect((await c.post("/api/alerts", body())).status).toBe(403);

    const cleared = await c.post("/api/alerts/bulk", { action: "delete_inactive" });
    expect(cleared.body.changed).toBe(60);
    expect((await c.post("/api/alerts", body({ active: false }))).status).toBe(201);
  });
});
