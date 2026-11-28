import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { linkTelegramChat, startTestApp, type TestClient } from "../../test/harness.js";
import { alertService } from "../service.js";
import type { PushSender } from "./push.js";
import type { FetchLike } from "./telegram.js";

/**
 * Channel delivery through fake transports: Telegram's HTTP call and the Web Push sender are
 * replaced, so these run offline and can assert exactly what would have been sent.
 */

type TelegramCall = { url: string; body: { chat_id: string; text: string } };

function fakeTelegram(status = 200, description?: string) {
  const calls: TelegramCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    // The bot's name lookup is not a message.
    if (url.endsWith("/getMe")) return { ok: true, status: 200, json: async () => ({ ok: true, result: { username: "depthwise_bot" } }) };
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return { ok: status >= 200 && status < 300, status, json: async () => (description ? { ok: false, description } : { ok: true }) };
  };
  return { calls, fetchImpl };
}

function fakePush(fail: Record<string, number> = {}) {
  const sent: { endpoint: string; payload: { title: string; body: string; data: Record<string, unknown> } }[] = [];
  const send: PushSender = async (sub, body) => {
    const status = fail[sub.endpoint];
    if (status) throw Object.assign(new Error(`Received unexpected response code ${status}`), { statusCode: status });
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
  };
  return { sent, send: vi.fn(send) };
}

let app: Awaited<ReturnType<typeof startTestApp>> | undefined;
let server: Server | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function setup(transports: Parameters<typeof startTestApp>[1]) {
  app = await startTestApp({}, transports);
  const c: TestClient = app.client();
  await c.register();
  return c;
}

const meId = async (c: TestClient): Promise<string> => (await c.get("/api/auth/me")).body.user.id;

const sub = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: `key-${n}`, auth: `auth-${n}` } });

describe("Telegram delivery (fake transport)", () => {
  it("sends the test message to the saved chat through the bot", async () => {
    const tg = fakeTelegram();
    const c = await setup({ settings: { telegramBotToken: "BOT:TOKEN", smtpFrom: "x" }, transports: { telegramFetch: tg.fetchImpl } });
    await linkTelegramChat(app!.ctx, await meId(c), 424242);
    tg.calls.length = 0; // the "Linked" reply is not what this test is about

    const r = await c.post("/api/alerts/channels/test", { channel: "telegram" });
    expect(r.body.delivery).toEqual({ ok: true, attempts: 1, status: 200 });
    expect(tg.calls).toHaveLength(1);
    expect(tg.calls[0].url).toBe("https://api.telegram.org/botBOT:TOKEN/sendMessage");
    expect(tg.calls[0].body.chat_id).toBe("424242");
    expect(tg.calls[0].body.text).toMatch(/^Test: Depthwise test alert\n/);
  });

  it("reports Telegram's own error text and status", async () => {
    const tg = fakeTelegram(400, "Bad Request: chat not found");
    const c = await setup({ settings: { telegramBotToken: "T", smtpFrom: "x" }, transports: { telegramFetch: tg.fetchImpl } });
    await linkTelegramChat(app!.ctx, await meId(c), 1);
    const r = await c.post("/api/alerts/channels/test", { channel: "telegram" });
    expect(r.body.delivery).toEqual({ ok: false, attempts: 1, status: 400, error: "Bad Request: chat not found" });
  });

  it("does not call Telegram before a chat id is saved", async () => {
    const tg = fakeTelegram();
    const c = await setup({ settings: { telegramBotToken: "T", smtpFrom: "x" }, transports: { telegramFetch: tg.fetchImpl } });
    const r = await c.post("/api/alerts/channels/test", { channel: "telegram" });
    expect(r.body.delivery).toMatchObject({ ok: false, attempts: 0 });
    expect(tg.calls).toHaveLength(0);
  });
});

describe("Web Push delivery (fake transport)", () => {
  it("sends one notification per subscribed browser with the alert's symbol for click-through", async () => {
    const push = fakePush();
    const c = await setup({ settings: { smtpFrom: "x" }, transports: { pushSend: push.send } });
    await c.post("/api/alerts/push", sub(1));
    await c.post("/api/alerts/push", sub(2));
    const created = (await c.post("/api/alerts", { symbol: "ETHUSDT", interval: "1h", conditions: [{ kind: "price", op: "above", value: 1 }] })).body.alert;
    const { notifier, repo } = alertService(app!.ctx);
    const a = repo.get(created.id)!;

    const d = await notifier.deliver({ eventId: 7, alert: a, price: 3000, message: "ETH above 1", readings: [], firedAt: Date.now() }, ["push"]);
    expect(d.push).toEqual({ ok: true, attempts: 2 });
    expect(push.sent.map((s) => s.endpoint).sort()).toEqual([sub(1).endpoint, sub(2).endpoint]);
    expect(push.sent[0].payload).toMatchObject({ body: "ETH above 1", data: { eventId: 7, alertId: a.id, symbol: "ETHUSDT", interval: "1h" } });
  });

  it("forgets subscriptions the push service reports gone and fails when none got through", async () => {
    const push = fakePush({ [sub(1).endpoint]: 410 });
    const c = await setup({ settings: { smtpFrom: "x" }, transports: { pushSend: push.send } });
    await c.post("/api/alerts/push", sub(1));
    const r = await c.post("/api/alerts/channels/test", { channel: "push" });
    expect(r.body.delivery).toMatchObject({ ok: false, attempts: 1 });
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(0);
  });

  it("keeps a subscription after a temporary failure", async () => {
    const push = fakePush({ [sub(1).endpoint]: 503 });
    const c = await setup({ settings: { smtpFrom: "x" }, transports: { pushSend: push.send } });
    await c.post("/api/alerts/push", sub(1));
    await c.post("/api/alerts/channels/test", { channel: "push" });
    expect((await c.get("/api/alerts/channels")).body.pushDevices).toBe(1);
  });
});

describe("webhook format", () => {
  const serve = async () => {
    const received: { headers: IncomingMessage["headers"]; body: string }[] = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (ch) => (body += ch));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.statusCode = 202;
        res.end();
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/hook`, received };
  };

  it("sends the alert's own message when the format is 'message', and the envelope by default", async () => {
    const hook = await serve();
    const c = await setup({ settings: { smtpFrom: "x" }, webhook: { allowPrivate: true, backoffMs: [] } });
    await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    const { repo, notifier } = alertService(app!.ctx);
    const created = (await c.post("/api/alerts", { symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "above", value: 1 }] })).body.alert;
    const a = repo.get(created.id)!;
    const cfg = repo.channels(a.userId);
    // The URL is a local test server, which the API refuses; write it straight to the repo.
    repo.saveChannels(a.userId, { ...cfg, webhookUrl: hook.url });

    const fire = (message: string) => notifier.deliver({ eventId: 1, alert: a, price: 2, message, readings: ["r"], firedAt: 0 }, ["webhook"]);
    expect((await fire("plain")).webhook).toEqual({ ok: true, attempts: 1, status: 202 });
    expect(JSON.parse(hook.received[0].body)).toMatchObject({ event: "alert.triggered", message: "plain" });

    expect((await c.put("/api/alerts/channels", { webhookFormat: "message" })).body.config.webhookFormat).toBe("message");
    await fire('{"side":"buy","qty":1}');
    await fire("BTC fired");
    expect(hook.received[1].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(hook.received[1].body)).toEqual({ side: "buy", qty: 1 });
    expect(hook.received[2].headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(hook.received[2].body).toBe("BTC fired");
    expect((await c.put("/api/alerts/channels", { webhookFormat: "xml" })).status).toBe(400);
  });
});
