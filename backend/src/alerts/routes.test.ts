import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLANS } from "../plans.js";
import { startTestApp, type TestClient } from "../test/harness.js";
import { alertService } from "./service.js";

let app: Awaited<ReturnType<typeof startTestApp>>;
let c: TestClient;

const alert = (over: object = {}) => ({
  name: "BTC breakout",
  symbol: "BTCUSDT",
  interval: "1h",
  conditions: [{ kind: "price", op: "crosses_above", value: 100000 }],
  ...over,
});

beforeEach(async () => {
  app = await startTestApp();
  c = app.client();
  await c.register();
});
afterEach(() => app.close());

describe("alerts API", () => {
  it("requires auth", async () => {
    expect((await app.client().get("/api/alerts")).status).toBe(401);
    expect((await app.client().post("/api/alerts", alert())).status).toBe(401);
  });

  it("creates, lists, edits, toggles and deletes", async () => {
    const created = await c.post("/api/alerts", alert({ triggerMode: "every_bar", cooldownSec: 60 }));
    expect(created.status).toBe(201);
    const id = created.body.alert.id;
    expect(created.body.alert).toMatchObject({ active: true, triggerMode: "every_bar", channels: ["push"], triggerCount: 0 });

    const list = await c.get("/api/alerts");
    expect(list.body.alerts).toHaveLength(1);
    expect(list.body.usage).toEqual({ active: 1, limit: PLANS.free.limits.serverAlerts });
    expect(list.body.available).toEqual({ push: true, telegram: false, webhook: false, email: false });

    const edited = await c.put(`/api/alerts/${id}`, alert({ name: "Edited", conditions: [{ kind: "rsi", op: "above", value: 70 }] }));
    expect(edited.status).toBe(200);
    expect(edited.body.alert).toMatchObject({ name: "Edited", conditions: [{ kind: "rsi", period: 14 }] });

    const off = await c.request("PATCH", `/api/alerts/${id}`, { active: false });
    expect(off.body.alert.active).toBe(false);
    expect((await c.get("/api/alerts")).body.usage.active).toBe(0);

    expect((await c.del(`/api/alerts/${id}`)).status).toBe(204);
    expect((await c.get("/api/alerts")).body.alerts).toHaveLength(0);
  });

  it("validates input", async () => {
    const bad = await c.post("/api/alerts", alert({ conditions: [] }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/at least one condition/);
    expect((await c.post("/api/alerts", alert({ symbol: "btc usdt" }))).status).toBe(400);
    expect((await c.post("/api/alerts", alert({ expiresAt: Date.now() - 1000 }))).status).toBe(400);
    expect((await c.post("/api/alerts", alert({ channels: ["telegram"] }))).status).toBe(400);
  });

  it("keeps users' alerts apart", async () => {
    const id = (await c.post("/api/alerts", alert())).body.alert.id;
    const other = app.client();
    await other.register("other@example.com");
    expect((await other.get("/api/alerts")).body.alerts).toHaveLength(0);
    expect((await other.del(`/api/alerts/${id}`)).status).toBe(404);
    expect((await other.put(`/api/alerts/${id}`, alert())).status).toBe(404);
    expect((await c.del("/api/alerts/not-a-uuid")).status).toBe(404);
  });

  it("enforces the plan's active alert limit and webhook entitlement", async () => {
    const limit = PLANS.free.limits.serverAlerts;
    for (let i = 0; i < limit; i++) expect((await c.post("/api/alerts", alert())).status).toBe(201);
    const over = await c.post("/api/alerts", alert());
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("limit_server_alerts");
    expect((await c.post("/api/alerts", alert({ active: false }))).status).toBe(201);

    const hook = await c.post("/api/alerts", alert({ active: false, channels: ["webhook"] }));
    expect(hook.body.code).toBe("limit_webhooks");
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    expect((await c.post("/api/alerts", alert({ channels: ["webhook"] }))).status).toBe(201);
  });

  it("stores channel settings and rejects private webhook URLs", async () => {
    const first = await c.get("/api/alerts/channels");
    expect(first.body.config).toMatchObject({ telegramChatId: null, webhookUrl: null, email: null });
    expect(first.body.config.webhookSecret).toHaveLength(32);
    expect(typeof first.body.vapidPublicKey).toBe("string");
    expect((await c.get("/api/alerts/channels")).body.config.webhookSecret).toBe(first.body.config.webhookSecret);

    const saved = await c.put("/api/alerts/channels", { telegramChatId: "123456", webhookUrl: "https://hooks.example.com/x" });
    expect(saved.body.config).toMatchObject({ telegramChatId: "123456", webhookUrl: "https://hooks.example.com/x" });

    expect((await c.put("/api/alerts/channels", { webhookUrl: "http://169.254.169.254/latest" })).status).toBe(400);
    expect((await c.put("/api/alerts/channels", { telegramChatId: "abc" })).status).toBe(400);

    const rotated = await c.put("/api/alerts/channels", { rotateWebhookSecret: true });
    expect(rotated.body.config.webhookSecret).not.toBe(first.body.config.webhookSecret);
  });

  it("registers push subscriptions", async () => {
    const sub = { endpoint: "https://push.example.com/abc", keys: { p256dh: "key", auth: "auth" } };
    expect((await c.post("/api/alerts/push", sub)).status).toBe(204);
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(1);
    expect((await c.post("/api/alerts/push", { ...sub, endpoint: "http://insecure" })).status).toBe(400);
    expect((await c.post("/api/alerts/push/unsubscribe", { endpoint: sub.endpoint })).status).toBe(204);
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(0);
  });

  it("lists, polls and clears history", async () => {
    const created = (await c.post("/api/alerts", alert())).body.alert;
    const { repo } = alertService(app.ctx);
    const first = repo.addEvent(repo.get(created.id)!, 100500, "fired 1", Date.now());
    repo.addEvent(repo.get(created.id)!, 100600, "fired 2", Date.now());

    const page = await c.get("/api/alerts/events?limit=1");
    expect(page.body.events.map((e: { message: string }) => e.message)).toEqual(["fired 2"]);
    const since = await c.get(`/api/alerts/events/since?after=${first}`);
    expect(since.body.events.map((e: { message: string }) => e.message)).toEqual(["fired 2"]);

    expect((await c.del("/api/alerts/events")).status).toBe(204);
    expect((await c.get("/api/alerts/events")).body.events).toEqual([]);
  });
});
