import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLANS } from "../plans.js";
import { startTestApp, type TestClient } from "../test/harness.js";
import type { EmailMessage } from "./delivery/email.js";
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

  it("says server alerts are spot only for a perp or venue-prefixed symbol", async () => {
    for (const symbol of ["BINANCE:BTCUSDT.P", "BTCUSDT.P"]) {
      const r = await c.post("/api/alerts", alert({ symbol }));
      expect(r.status).toBe(400);
      expect(r.body.error).toBe("Server alerts work on Binance spot pairs only");
    }
    const bad = await c.post("/api/alerts", alert({ symbol: "b" }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("Invalid symbol");
  });

  it("lists which alerts are paused because their source is off", async () => {
    const id = (await c.post("/api/alerts", alert())).body.alert.id;
    expect((await c.get("/api/alerts")).body.pausedIds).toEqual([]);
    process.env.DISABLED_SOURCES = "binance";
    try {
      expect((await c.get("/api/alerts")).body.pausedIds).toEqual([id]);
    } finally {
      delete process.env.DISABLED_SOURCES;
    }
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

    const saved = await c.put("/api/alerts/channels", { webhookUrl: "https://hooks.example.com/x" });
    expect(saved.body.config).toMatchObject({ telegramChatId: null, webhookUrl: "https://hooks.example.com/x" });

    expect((await c.put("/api/alerts/channels", { webhookUrl: "http://169.254.169.254/latest" })).status).toBe(400);
    expect((await c.put("/api/alerts/channels", { telegramChatId: "123456" })).status).toBe(400); // see telegramLink.test.ts

    const rotated = await c.put("/api/alerts/channels", { rotateWebhookSecret: true });
    expect(rotated.body.config.webhookSecret).not.toBe(first.body.config.webhookSecret);
  });

  it("registers push subscriptions", async () => {
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "key", auth: "auth" } };
    expect((await c.post("/api/alerts/push", sub)).status).toBe(204);
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(1);
    expect((await c.post("/api/alerts/push", { ...sub, endpoint: "http://insecure" })).status).toBe(400);
    expect((await c.post("/api/alerts/push/unsubscribe", { endpoint: sub.endpoint })).status).toBe(204);
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(0);
  });

  it("stores the per-alert toast and sound switches", async () => {
    const created = (await c.post("/api/alerts", alert({ toast: false }))).body.alert;
    expect(created).toMatchObject({ toast: false, sound: true });
    const edited = await c.put(`/api/alerts/${created.id}`, alert({ toast: true, sound: false }));
    expect(edited.body.alert).toMatchObject({ toast: true, sound: false });
    // A plain on/off switch keeps them.
    const off = await c.request("PATCH", `/api/alerts/${created.id}`, { active: false });
    expect(off.body.alert).toMatchObject({ active: false, toast: true, sound: false });
  });

  it("stores range conditions", async () => {
    const r = await c.post("/api/alerts", alert({ conditions: [{ kind: "price", op: "enters", value: 60000, high: 65000 }] }));
    expect(r.status).toBe(201);
    expect(r.body.alert.conditions).toEqual([{ kind: "price", op: "enters", value: 60000, high: 65000 }]);
    expect((await c.post("/api/alerts", alert({ conditions: [{ kind: "price", op: "inside", value: 60000 }] }))).status).toBe(400);
  });

  it("extends the expiry without re-arming a running alert, and restarts an expired one", async () => {
    const soon = Date.now() + 3600_000;
    const created = (await c.post("/api/alerts", alert({ triggerMode: "every_time", expiresAt: soon }))).body.alert;
    const { repo } = alertService(app.ctx);
    repo.markFired(created.id, Date.now(), 1);

    const later = soon + 7 * 86_400_000;
    const extended = await c.request("PATCH", `/api/alerts/${created.id}`, { expiresAt: later });
    expect(extended.status).toBe(200);
    expect(extended.body.alert).toMatchObject({ expiresAt: later, active: true });
    expect(extended.body.alert.lastTriggeredAt).not.toBeNull();

    // Expired and switched off by the engine: extending and switching on together brings it back.
    app.ctx.db.prepare("UPDATE alerts SET expires_at = ?, active = 0 WHERE id = ?").run(Date.now() - 1000, created.id);
    expect((await c.request("PATCH", `/api/alerts/${created.id}`, { active: true })).status).toBe(400);
    const restarted = await c.request("PATCH", `/api/alerts/${created.id}`, { active: true, expiresAt: later });
    expect(restarted.body.alert).toMatchObject({ active: true, expiresAt: later, lastTriggeredAt: null });

    expect((await c.request("PATCH", `/api/alerts/${created.id}`, { expiresAt: null })).body.alert.expiresAt).toBeNull();
    expect((await c.request("PATCH", `/api/alerts/${created.id}`, {})).status).toBe(400);
  });

  it("pauses, resumes and deletes inactive alerts in bulk", async () => {
    const limit = PLANS.free.limits.serverAlerts;
    const ids: string[] = [];
    for (let i = 0; i < limit; i++) ids.push((await c.post("/api/alerts", alert({ name: `a${i}` }))).body.alert.id);
    const parked = (await c.post("/api/alerts", alert({ name: "parked", active: false }))).body.alert.id;

    const paused = await c.post("/api/alerts/bulk", { action: "pause" });
    expect(paused.body).toMatchObject({ changed: limit, skipped: 0, usage: { active: 0, limit } });
    expect(paused.body.alerts.every((a: { active: boolean }) => !a.active)).toBe(true);

    // limit + 1 paused alerts, room for `limit`: one waits, with the reason.
    const resumed = await c.post("/api/alerts/bulk", { action: "resume" });
    expect(resumed.body).toMatchObject({ changed: limit, skipped: 1, usage: { active: limit } });
    expect(resumed.body.reason).toMatch(/plan allows/);
    const waiting = resumed.body.alerts.filter((a: { active: boolean }) => !a.active);
    expect(waiting).toHaveLength(1);

    // Limited to some ids.
    const running = [parked, ...ids].find((id) => id !== waiting[0].id)!;
    const one = await c.post("/api/alerts/bulk", { action: "pause", ids: [running] });
    expect(one.body).toMatchObject({ changed: 1, usage: { active: limit - 1 } });

    const removed = await c.post("/api/alerts/bulk", { action: "delete_inactive" });
    expect(removed.body.changed).toBe(2);
    expect(removed.body.alerts).toHaveLength(limit - 1);
    expect((await c.post("/api/alerts/bulk", { action: "explode" })).status).toBe(400);
  });

  it("bulk actions never touch another user's alerts", async () => {
    const theirs = app.client();
    await theirs.register("other@example.com");
    const id = (await theirs.post("/api/alerts", alert({ active: false }))).body.alert.id;
    await c.post("/api/alerts/bulk", { action: "delete_inactive", ids: [id] });
    await c.post("/api/alerts/bulk", { action: "resume", ids: [id] });
    expect((await theirs.get("/api/alerts")).body.alerts).toMatchObject([{ id, active: false }]);
  });

  it("does not resume expired alerts in bulk", async () => {
    const id = (await c.post("/api/alerts", alert({ active: false, expiresAt: Date.now() + 60_000 }))).body.alert.id;
    app.ctx.db.prepare("UPDATE alerts SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, id);
    const r = await c.post("/api/alerts/bulk", { action: "resume" });
    expect(r.body).toMatchObject({ changed: 0, skipped: 1 });
    expect(r.body.reason).toMatch(/Expired/);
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

describe("push subscription safety", () => {
  const sub = (n: number, keys = { p256dh: `key-${n}`, auth: `auth-${n}` }) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys });

  it("only accepts endpoints on known browser push services", async () => {
    for (const endpoint of ["https://10.0.0.5:8443/x", "https://169.254.169.254/latest", "https://internal.corp/x", "https://fcm.googleapis.com:8443/x"]) {
      expect((await c.post("/api/alerts/push", { ...sub(1), endpoint })).status).toBe(400);
    }
    expect((await c.post("/api/alerts/push", { ...sub(1), endpoint: "https://abc.notify.windows.com/w/?token=x" })).status).toBe(204);
  });

  it("keeps the newest subscriptions per user", async () => {
    for (let i = 0; i < 12; i++) expect((await c.post("/api/alerts/push", sub(i))).status).toBe(204);
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(10);
  });

  it("does not let another user take over a known endpoint", async () => {
    await c.post("/api/alerts/push", sub(1));
    const other = app.client();
    await other.register("other@example.com");
    await other.post("/api/alerts/push", sub(1, { p256dh: "attacker", auth: "attacker" }));
    expect((await other.get("/api/alerts/channels")).body.pushDevices).toBe(0);
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(1);
  });
});

describe("alert email confirmation", () => {
  let mail: EmailMessage[];
  let mailApp: Awaited<ReturnType<typeof startTestApp>>;
  let m: TestClient;

  beforeEach(async () => {
    mail = [];
    mailApp = await startTestApp({}, {
      settings: { smtpFrom: "alerts@test" },
      mailer: async (msg) => {
        mail.push(msg);
        return { ok: true, attempts: 1 };
      },
    });
    m = mailApp.client();
    await m.register();
  });
  afterEach(() => mailApp.close());

  const linkIn = (text: string) => {
    const url = new URL(/https?:\/\/\S+/.exec(text)![0]);
    return url.pathname + url.search;
  };

  it("mails nothing to an address until its owner opens the confirmation link", async () => {
    const saved = await m.put("/api/alerts/channels", { email: "stranger@example.com" });
    expect(saved.body.config).toMatchObject({ email: null, emailPending: "stranger@example.com" });
    expect(saved.body.emailConfirmation).toMatchObject({ ok: true });
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toBe("stranger@example.com");

    // Unconfirmed, and the account email is unverified too: the test alert goes nowhere.
    const test = await m.post("/api/alerts/channels/test", { channel: "email" });
    expect(test.body.delivery).toMatchObject({ ok: false, error: "Confirm your email address first" });
    expect(mail).toHaveLength(1);

    expect((await fetch(`${mailApp.base}/api/alerts/channels/email/confirm?token=forged`)).status).toBe(400);
    const confirm = await fetch(mailApp.base + linkIn(mail[0].text));
    expect(confirm.status).toBe(200);
    const after = await m.get("/api/alerts/channels");
    expect(after.body.config).toMatchObject({ email: "stranger@example.com", emailPending: null });
    // Links are single-use.
    expect((await fetch(mailApp.base + linkIn(mail[0].text))).status).toBe(400);
  });

  it("confirming the account email verifies the account", async () => {
    await m.put("/api/alerts/channels", { email: "trader@example.com" });
    // Opened in the browser the account is signed in to, so its password and session stay.
    expect((await fetch(mailApp.base + linkIn(mail[0].text), { headers: { cookie: m.cookie } })).status).toBe(200);
    const info = (await m.get("/api/alerts/channels")).body;
    expect(info).toMatchObject({ accountEmailVerified: true, config: { email: null, emailPending: null } });
    expect((await m.post("/api/alerts/channels/test", { channel: "email" })).body.delivery.ok).toBe(true);
    expect(mail.at(-1)!.to).toBe("trader@example.com");
  });

  it("limits confirmation emails per user", async () => {
    for (let i = 0; i < 5; i++) expect((await m.put("/api/alerts/channels", { email: `x${i}@example.com` })).body.emailConfirmation.ok).toBe(true);
    const over = await m.put("/api/alerts/channels", { email: "x9@example.com" });
    expect(over.body.emailConfirmation).toMatchObject({ ok: false });
    expect(mail).toHaveLength(5);
  });
});
