import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { authRouter } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { openDatabase } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { fakeMarket, scriptedClient, type ScriptedTurn } from "../test/aiFakes.js";
import { TestClient, verifyEmail } from "../test/harness.js";
import { aiRouter } from "./routes.js";
import { aiSettingsFromEnv, type AiSettings } from "./settings.js";
import { aiUsageRepo, normaliseEmail } from "./usage.js";

const SETTINGS: AiSettings = { apiKey: "test", model: "claude-opus-5-5", effort: "medium", maxTurns: 8, maxTokens: 64_000, perMinute: 100, freeMaxTokens: 8000, freeMonthlyCap: 1000 };
const BODY = { messages: [{ role: "user", content: "Explain this move" }], context: { symbol: "BTCUSDT", interval: "1h" } };
const TOOL: ScriptedTurn = { tools: [{ id: "t1", name: "get_funding_oi", input: { symbol: "BTCUSDT" } }] };
const DAY = 86_400_000;

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  const close = stop;
  stop = undefined;
  await close?.();
});

async function start(turns: ScriptedTurn[], settings: Partial<AiSettings> = {}) {
  const db = openDatabase(":memory:");
  const ctx: AppContext = {
    db,
    repos: createRepos(db),
    auth: { jwtSecret: "test-secret-test-secret-test-secret", sessionTtlMs: 3600_000, cookieSecure: false, bcryptRounds: 4, loginLimit: { windowMs: 60_000, max: 100 }, registerLimit: { windowMs: 60_000, max: 100 } },
    frontendOrigins: ["http://localhost:3000"],
    publicApiUrl: "http://localhost:0",
    devBilling: false,
  };
  const scripted = scriptedClient(turns);
  const app = express();
  app.use("/api/auth", authRouter(ctx));
  app.use("/api/ai", aiRouter(ctx, { settings: { ...SETTINGS, ...settings }, client: scripted.client, market: fakeMarket() }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = () => new Promise<void>((resolve) => server.close(() => (db.close(), resolve())));
  const account = async (email: string, verified = true) => {
    const c = new TestClient(base);
    await c.register(email);
    if (verified) verifyEmail(ctx, email);
    return c;
  };
  const chat = async (c: TestClient) => {
    const res = await fetch(`${base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: c.cookie }, body: JSON.stringify(BODY) });
    const text = await res.text();
    return { status: res.status, text, json: res.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as Record<string, unknown>) : null };
  };
  return { ctx, db, base, account, chat, requests: scripted.requests };
}

describe("the free request needs a confirmed email", () => {
  it("refuses an unconfirmed account without calling the model, and says what to do", async () => {
    const app = await start([{ text: "hello" }]);
    const c = await app.account("new@example.com", false);
    const status = (await c.get("/api/ai/status")).body.free;
    expect(status).toEqual({ used: false, available: false, paused: false, emailRequired: true });
    const res = await app.chat(c);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "email_unverified", free: { used: false, emailRequired: true } });
    expect(app.requests).toHaveLength(0);
    // Nothing was taken: after confirming, the free request is still there.
    verifyEmail(app.ctx, "new@example.com");
    expect((await c.get("/api/ai/status")).body.free).toMatchObject({ used: false, available: true, emailRequired: false });
    expect((await app.chat(c)).status).toBe(200);
    expect(app.requests).toHaveLength(1);
  });
});

describe("one free request per person, not per sign-up", () => {
  it("is not given again after the account is deleted and the same email signs up again", async () => {
    const app = await start([{ text: "first" }, { text: "second" }]);
    const c = await app.account("again@example.com");
    expect((await app.chat(c)).status).toBe(200);
    // Account deletion: the user row goes; the claim stays (it has no foreign key).
    app.db.prepare("DELETE FROM users WHERE email = ?").run("again@example.com");
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM ai_free_claims").get()).toMatchObject({ n: 1 });
    const back = await app.account("again@example.com");
    expect((await back.get("/api/ai/status")).body.free.used).toBe(false); // not yet known to this account
    const res = await app.chat(back);
    expect(res.status).toBe(402);
    expect(res.json).toMatchObject({ code: "free_used" });
    expect(app.requests).toHaveLength(1);
    expect((await back.get("/api/ai/status")).body.free).toMatchObject({ used: true, available: false });
  });

  it("counts aliases of one mailbox once", async () => {
    expect(normaliseEmail("Jane.Doe+news@Gmail.com")).toBe("janedoe@gmail.com");
    expect(normaliseEmail("janedoe@googlemail.com")).toBe("janedoe@gmail.com");
    expect(normaliseEmail("a.b+c@example.com")).toBe("a.b@example.com");
    const app = await start([{ text: "first" }, { text: "never" }]);
    const first = await app.account("jane.doe@gmail.com");
    expect((await app.chat(first)).status).toBe(200);
    const alias = await app.account("j.a.n.e.d.o.e+two@gmail.com");
    expect((await app.chat(alias)).status).toBe(402);
    expect(app.requests).toHaveLength(1);
  });

  it("counts the same Google account once, even when it signs up again under another email", async () => {
    const app = await start([{ text: "first" }, { text: "never" }]);
    const a = await app.account("first@example.com");
    app.db.prepare("UPDATE users SET google_sub = 'g-1' WHERE email = ?").run("first@example.com");
    expect((await app.chat(a)).status).toBe(200);
    // The account is deleted; the same Google account signs up again with a different address.
    app.db.prepare("DELETE FROM users WHERE email = ?").run("first@example.com");
    const b = await app.account("second@example.com");
    app.db.prepare("UPDATE users SET google_sub = 'g-1' WHERE email = ?").run("second@example.com");
    expect((await app.chat(b)).status).toBe(402);
    expect(app.requests).toHaveLength(1);
  });

  it("gives the claim back with the free request when the provider fails before answering", async () => {
    const app = await start([]); // the scripted client throws on its first turn
    const c = await app.account("fail@example.com");
    expect((await app.chat(c)).text).toContain("error");
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM ai_free_claims").get()).toMatchObject({ n: 0 });
    expect(aiUsageRepo(app.db).free(app.ctx.repos.users.findByEmail("fail@example.com")!.id).used).toBe(false);
  });
});

describe("the free request is short", () => {
  it("stops after three model calls even when the model keeps asking for tools", async () => {
    const app = await start([TOOL, TOOL, TOOL, TOOL, TOOL, TOOL]);
    const c = await app.account("tools@example.com");
    await app.chat(c);
    expect(app.requests).toHaveLength(3);
  });

  it("reads AI_FREE_MAX_TURNS (default 3, at most 8) and AI_FREE_DAILY_CAP (default 300)", () => {
    expect(aiSettingsFromEnv({})).toMatchObject({ freeMaxTurns: 3, freeDailyCap: 300 });
    expect(aiSettingsFromEnv({ AI_FREE_MAX_TURNS: "2", AI_FREE_DAILY_CAP: "50" })).toMatchObject({ freeMaxTurns: 2, freeDailyCap: 50 });
    expect(aiSettingsFromEnv({ AI_FREE_MAX_TURNS: "99", AI_FREE_DAILY_CAP: "0" })).toMatchObject({ freeMaxTurns: 8, freeDailyCap: 0 });
    expect(aiSettingsFromEnv({ AI_FREE_MAX_TURNS: "0", AI_FREE_DAILY_CAP: "x" })).toMatchObject({ freeMaxTurns: 3, freeDailyCap: 300 });
  });
});

describe("the server-wide caps count free claims only, and are exact", () => {
  it("ignores old plan-credit usage rows", async () => {
    const app = await start([{ text: "ok" }], { freeMonthlyCap: 1 });
    const c = await app.account("cap@example.com");
    const user = app.ctx.repos.users.findByEmail("cap@example.com")!;
    // Credits used under the old plan model leave rows in ai_usage that are not free requests.
    app.db.prepare("INSERT INTO ai_usage (user_id, month, requests, updated_at) VALUES (?, ?, 500, ?)").run(user.id, new Date().toISOString().slice(0, 7), Date.now());
    expect(aiUsageRepo(app.db).servedInMonth()).toBe(0);
    expect((await c.get("/api/ai/status")).body.free).toMatchObject({ available: true, paused: false });
    expect((await app.chat(c)).status).toBe(200);
    expect(aiUsageRepo(app.db).servedInMonth()).toBe(1);
  });

  it("never hands out more than the cap when requests arrive together", async () => {
    const app = await start([{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }, { text: "e" }], { freeMonthlyCap: 2 });
    const clients = await Promise.all(["a", "b", "c", "d", "e"].map((n) => app.account(`${n}@example.com`)));
    const results = await Promise.all(clients.map((c) => app.chat(c)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    expect(results.filter((r) => r.status === 503)).toHaveLength(3);
    expect(aiUsageRepo(app.db).servedInMonth()).toBe(2);
    // The ones that were turned away keep their free request.
    const refused = clients.filter((_, i) => results[i]!.status === 503);
    for (const c of refused) expect((await c.get("/api/ai/status")).body.free).toMatchObject({ used: false, paused: true });
  });

  it("has a daily cap as well, which a new day resets", async () => {
    const app = await start([], { freeMonthlyCap: 1000, freeDailyCap: 1 });
    const usage = aiUsageRepo(app.db);
    const a = await app.account("a@example.com");
    const b = await app.account("b@example.com");
    const caps = { monthly: 1000, daily: 1 };
    const t = Date.UTC(2026, 11, 10, 12);
    expect(usage.tryConsume(app.ctx.repos.users.findByEmail("a@example.com")!.id, caps, t)).toMatchObject({ ok: true });
    expect(usage.tryConsume(app.ctx.repos.users.findByEmail("b@example.com")!.id, caps, t + 3600_000)).toEqual({ ok: false, reason: "paused" });
    expect(usage.servedToday(t)).toBe(1);
    expect(usage.tryConsume(app.ctx.repos.users.findByEmail("b@example.com")!.id, caps, t + DAY)).toMatchObject({ ok: true });
    expect(usage.servedInMonth(t)).toBe(2);
    expect(a.cookie && b.cookie).toBeTruthy();
  });
});
