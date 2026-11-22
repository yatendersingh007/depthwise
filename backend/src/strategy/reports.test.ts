import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestApp, type TestClient } from "../test/harness.js";
import { MAX_REPORT_BYTES, MAX_REPORTS_PER_USER } from "./reports.js";

let app: Awaited<ReturnType<typeof startTestApp>>;
let c: TestClient;

const snapshot = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  title: "EMA cross on BTC",
  symbols: ["BTCUSDT"],
  interval: "1H",
  metrics: { netProfit: 120.5, profitFactor: "Infinity" },
  trades: [{ symbol: "BTCUSDT", side: "long" }],
  ...extra,
});

beforeEach(async () => {
  app = await startTestApp();
  c = app.client();
  await c.register();
});
afterEach(() => app.close());

describe("shared strategy reports (strategy-37)", () => {
  it("needs an account to create or list, but not to read", async () => {
    const anon = app.client();
    expect((await anon.post("/api/strategy/reports", { snapshot: snapshot() })).status).toBe(401);
    expect((await anon.get("/api/strategy/reports")).status).toBe(401);

    const created = await c.post("/api/strategy/reports", { snapshot: snapshot() });
    expect(created.status).toBe(201);
    expect(created.body.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created.body.title).toBe("EMA cross on BTC");

    const read = await anon.get(`/api/strategy/reports/${created.body.id}`);
    expect(read.status).toBe(200);
    expect(read.body.snapshot).toEqual(snapshot());
    expect(read.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("lists the owner's reports with view counts and deletes only their own", async () => {
    const { body } = await c.post("/api/strategy/reports", { snapshot: snapshot() });
    await app.client().get(`/api/strategy/reports/${body.id}`);
    await app.client().get(`/api/strategy/reports/${body.id}`);
    const list = await c.get("/api/strategy/reports");
    expect(list.body.limit).toBe(MAX_REPORTS_PER_USER);
    expect(list.body.reports).toHaveLength(1);
    expect(list.body.reports[0]).toMatchObject({ id: body.id, title: "EMA cross on BTC", views: 2 });

    const other = app.client();
    await other.register("other@example.com");
    expect((await other.get("/api/strategy/reports")).body.reports).toEqual([]);
    expect((await other.del(`/api/strategy/reports/${body.id}`)).status).toBe(404);
    expect((await c.del(`/api/strategy/reports/${body.id}`)).status).toBe(204);
    expect((await app.client().get(`/api/strategy/reports/${body.id}`)).status).toBe(404);
  });

  it("validates the snapshot and its size", async () => {
    expect((await c.post("/api/strategy/reports", {})).status).toBe(400);
    expect((await c.post("/api/strategy/reports", { snapshot: snapshot({ v: 2 }) })).status).toBe(400);
    expect((await c.post("/api/strategy/reports", { snapshot: snapshot({ title: "" }) })).status).toBe(400);
    expect((await c.post("/api/strategy/reports", { snapshot: snapshot({ symbols: [] }) })).status).toBe(400);
    const big = await c.post("/api/strategy/reports", { snapshot: snapshot({ pad: "x".repeat(MAX_REPORT_BYTES) }) });
    expect(big.status).toBe(413);
  });

  it("answers 404 for unknown or malformed ids", async () => {
    expect((await c.get("/api/strategy/reports/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
    expect((await c.get("/api/strategy/reports/not-an-id")).status).toBe(404);
    expect((await c.get("/api/strategy/reports/..%2F..%2Fetc")).status).toBe(404);
  });
});
