import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DhanLock } from "../brokers/dhan/lock.js";
import { startTestApp } from "../test/harness.js";
import type { FetchLike } from "./delivery/telegram.js";
import { alertService } from "./service.js";
import { POLLING_LOCK_FILE, startTelegramPolling } from "./telegramPolling.js";

/** The dev polling fallback: one consumer, never alongside a webhook, same handler as the webhook. */
const TOKEN = "999:POLL-TOKEN";
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tv-tgpoll-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Call = { method: string; body: Record<string, unknown> };

/** A fake Telegram API: `reply(method, call index)` answers, or returns "hang" to wait until aborted. */
function fakeApi(reply: (method: string, n: number) => { status?: number; body: object } | "hang") {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const method = url.split("/").pop()!;
    calls.push({ method, body: JSON.parse(String(init.body)) });
    const r = reply(method, calls.filter((c) => c.method === method).length);
    if (r === "hang") {
      return new Promise<never>((_res, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true }));
    }
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.body };
  };
  return { calls, fetchImpl };
}

const noSleep = async () => {};
const base = (api: ReturnType<typeof fakeApi>, over: object = {}) => {
  const logs: string[] = [];
  const handled: unknown[] = [];
  return {
    logs,
    handled,
    deps: { token: TOKEN, dataDir: dir, handle: async (u: unknown) => void handled.push(u), fetchImpl: api.fetchImpl, log: (l: string) => logs.push(l), longPollSeconds: 0, sleep: noSleep, ...over },
  };
};

describe("telegram polling", () => {
  it("refuses to start when a webhook is set, says why once, and never asks for updates", async () => {
    const api = fakeApi((m) => ({ body: { ok: true, result: m === "getWebhookInfo" ? { url: "https://api.example.com/hook" } : [] } }));
    const t = base(api);
    const h = startTelegramPolling(t.deps);
    expect(await h.done).toBe("webhook-set");
    expect(api.calls.map((c) => c.method)).toEqual(["getWebhookInfo"]);
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toMatch(/webhook is set/);
    expect(existsSync(path.join(dir, POLLING_LOCK_FILE))).toBe(false); // released
  });

  it("refuses to start when it cannot tell whether a webhook is set", async () => {
    const api = fakeApi(() => ({ status: 502, body: { ok: false } }));
    const t = base(api);
    expect(await startTelegramPolling(t.deps).done).toBe("webhook-unknown");
    expect(api.calls.map((c) => c.method)).toEqual(["getWebhookInfo"]);
  });

  it("refuses to start while another live process holds the polling lock, without calling Telegram", async () => {
    const holder = new DhanLock(dir, { fileName: POLLING_LOCK_FILE, pid: 111, host: "box", alive: () => true });
    expect(holder.acquire().held).toBe(true);
    const api = fakeApi(() => ({ body: { ok: true, result: { url: "" } } }));
    const t = base(api, { lock: new DhanLock(dir, { fileName: POLLING_LOCK_FILE, pid: 222, host: "box", alive: () => true }) });
    expect(await startTelegramPolling(t.deps).done).toBe("lock-held");
    expect(api.calls).toHaveLength(0);
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toMatch(/process 111/);
    expect(holder.held).toBe(true); // the holder is untouched
  });

  it("takes a lock whose holder is gone", async () => {
    const dead = new DhanLock(dir, { fileName: POLLING_LOCK_FILE, pid: 111, host: "box", alive: () => false });
    dead.acquire();
    const api = fakeApi((m, n) => (m === "getWebhookInfo" ? { body: { ok: true, result: { url: "" } } } : n === 1 ? { body: { ok: true, result: [] } } : "hang"));
    const t = base(api, { lock: new DhanLock(dir, { fileName: POLLING_LOCK_FILE, pid: 222, host: "box", alive: (p: number) => p === 222 }) });
    const h = startTelegramPolling(t.deps);
    await vi.waitFor(() => expect(api.calls.filter((c) => c.method === "getUpdates")).toHaveLength(2));
    expect(existsSync(path.join(dir, POLLING_LOCK_FILE))).toBe(true);
    h.stop();
    expect(await h.done).toBe("stopped");
    expect(existsSync(path.join(dir, POLLING_LOCK_FILE))).toBe(false);
  });

  it("hands every update to the handler, moves the offset past it, and stops on request", async () => {
    const api = fakeApi((m, n) => {
      if (m === "getWebhookInfo") return { body: { ok: true, result: { url: "" } } };
      if (n === 1) return { body: { ok: true, result: [{ update_id: 5, message: { text: "a" } }, { update_id: 6, message: { text: "b" } }] } };
      return "hang";
    });
    const t = base(api);
    const h = startTelegramPolling(t.deps);
    await vi.waitFor(() => expect(api.calls.filter((c) => c.method === "getUpdates")).toHaveLength(2));
    h.stop();
    expect(await h.done).toBe("stopped");
    expect(t.handled).toHaveLength(2);
    const polls = api.calls.filter((c) => c.method === "getUpdates");
    expect(polls[0].body).toMatchObject({ offset: 0, allowed_updates: ["message"] });
    expect(polls[1].body.offset).toBe(7);
  });

  it("stops on a 409 (another consumer) instead of hammering Telegram", async () => {
    const api = fakeApi((m) => (m === "getWebhookInfo" ? { body: { ok: true, result: { url: "" } } } : { status: 409, body: { ok: false, description: "Conflict" } }));
    const t = base(api);
    expect(await startTelegramPolling(t.deps).done).toBe("conflict");
    expect(api.calls.filter((c) => c.method === "getUpdates")).toHaveLength(1);
  });

  it("survives a throwing handler and failed polls, backs off, and never logs the token", async () => {
    const sleeps: number[] = [];
    const api = fakeApi((m, n) => {
      if (m === "getWebhookInfo") return { body: { ok: true, result: { url: "" } } };
      if (n === 1) return { status: 500, body: { ok: false, description: `boom at /bot${TOKEN}/getUpdates` } };
      if (n === 2) return { status: 500, body: { ok: false, description: "again" } };
      if (n === 3) return { body: { ok: true, result: [{ update_id: 1 }] } };
      return "hang";
    });
    let h!: ReturnType<typeof startTelegramPolling>;
    const t = base(api, {
      sleep: async (ms: number) => void sleeps.push(ms),
      handle: async () => {
        throw new Error(`handler failed with ${TOKEN}`);
      },
    });
    h = startTelegramPolling(t.deps);
    await vi.waitFor(() => expect(api.calls.filter((c) => c.method === "getUpdates")).toHaveLength(4));
    h.stop();
    await h.done;
    expect(sleeps).toEqual([2000, 4000]);
    expect(t.logs.join("\n")).not.toContain(TOKEN);
    expect(t.logs.join("\n")).toMatch(/could not be handled/);
  });
});

describe("polling and the webhook share one handler", () => {
  it("a /start code delivered by getUpdates links the chat exactly like the webhook does", async () => {
    const app = await startTestApp({}, { settings: { telegramBotToken: TOKEN, telegramBotName: "depthwise_bot", smtpFrom: "x" }, transports: { telegramFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) } });
    try {
      const c = app.client();
      app.ctx.repos.users.markEmailVerified((await c.register()).body.user.id);
      const code = (await c.post("/api/alerts/telegram/link-code")).body.code as string;
      const api = fakeApi((m, n) => {
        if (m === "getWebhookInfo") return { body: { ok: true, result: { url: "" } } };
        if (n === 1) return { body: { ok: true, result: [{ update_id: 10, message: { text: `/start ${code}`, chat: { id: 8080, type: "private" } } }] } };
        return "hang";
      });
      const h = startTelegramPolling({ token: TOKEN, dataDir: dir, handle: alertService(app.ctx).telegram.handleUpdate, fetchImpl: api.fetchImpl, log: () => {}, longPollSeconds: 0 });
      await vi.waitFor(async () => expect((await c.get("/api/alerts/channels")).body.config.telegramChatId).toBe("8080"));
      h.stop();
      await h.done;
    } finally {
      await app.close();
    }
  });
});
