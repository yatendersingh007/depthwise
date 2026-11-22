import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authRouter } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { openDatabase } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { PLANS } from "../plans.js";
import { createSecretBox } from "../security/secretBox.js";
import { fakeMarket, scriptedClient } from "../test/aiFakes.js";
import { TestClient } from "../test/harness.js";
import { byokRepo, keyCheckFailure, ownKeyFailure, redactKeys, type KeyCheck } from "./byok.js";
import type { ChatClient } from "./chat.js";
import { aiRouter, type AiRouterDeps } from "./routes.js";
import type { AiSettings } from "./settings.js";

const SECRET = "byok-test-secret-byok-test-secret-0123456789";
const USER_KEY = "sk-ant-api03-userOwnKeyAbcdefghijklmnopqrstuvwxyz0123456789-WXyz";
const SETTINGS: AiSettings = { apiKey: "server-key", model: "claude-opus-5-5", effort: "medium", maxTurns: 4, maxTokens: 64_000, perMinute: 100 };
const BODY = { messages: [{ role: "user", content: "Explain this move" }], context: { symbol: "BTCUSDT", interval: "1h" } };

const apiError = (status: number) => Anthropic.APIError.generate(status, { type: "error", error: { type: "x", message: "nope" } }, "nope", new Headers());

/** A ChatClient whose every request fails with `err`. */
const failingClient = (err: unknown): ChatClient => ({
  beta: {
    messages: {
      stream() {
        throw err;
      },
    },
  },
});

function parseSse(text: string) {
  return text
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("event:"))
    .map((chunk) => {
      const [eventLine, dataLine] = chunk.split("\n");
      return { event: eventLine.slice(7), data: JSON.parse(dataLine.slice(6)) };
    });
}

interface Options {
  withServerKey?: boolean;
  secret?: string;
  check?: (key: string) => Promise<KeyCheck>;
  own?: (key: string) => ChatClient;
  saveLimit?: AiRouterDeps["byokSaveLimit"];
}

async function startApp(opts: Options = {}) {
  const db = openDatabase(":memory:");
  const ctx: AppContext = {
    db,
    repos: createRepos(db),
    auth: {
      jwtSecret: "test-secret-test-secret-test-secret",
      sessionTtlMs: 3600_000,
      cookieSecure: false,
      bcryptRounds: 4,
      loginLimit: { windowMs: 60_000, max: 100 },
      registerLimit: { windowMs: 60_000, max: 100 },
    },
    frontendOrigins: ["http://localhost:3000"],
    publicApiUrl: "http://localhost:0",
    devBilling: false,
  };
  const server = scriptedClient(Array.from({ length: 10 }, () => ({ text: "Server answer." })));
  const ownKeys: string[] = [];
  const ownRequests = scriptedClient(Array.from({ length: 10 }, () => ({ text: "Own-key answer." })));
  const checked: string[] = [];
  const withServerKey = opts.withServerKey ?? true;
  const app = express();
  app.use("/api/auth", authRouter(ctx));
  app.use(
    "/api/ai",
    aiRouter(ctx, {
      settings: { ...SETTINGS, apiKey: withServerKey ? "server-key" : undefined },
      client: withServerKey ? server.client : undefined,
      market: fakeMarket(),
      encryptionSecret: "secret" in opts ? opts.secret : SECRET,
      ownClient: (key) => {
        ownKeys.push(key);
        return opts.own ? opts.own(key) : ownRequests.client;
      },
      checkKey: async (key) => {
        checked.push(key);
        return opts.check ? opts.check(key) : { ok: true };
      },
      byokSaveLimit: opts.saveLimit,
    }),
  );
  const http: Server = createServer(app);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return {
    ctx,
    base,
    serverRequests: server.requests,
    ownRequests: ownRequests.requests,
    ownKeys,
    checked,
    close: () => new Promise<void>((resolve) => http.close(() => (db.close(), resolve()))),
  };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function signedIn(app: App) {
  const c = new TestClient(app.base);
  await c.register();
  const user = app.ctx.repos.users.findByEmail("trader@example.com")!;
  return { c, user };
}

const chat = async (app: App, c: TestClient) => {
  const res = await fetch(`${app.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: c.cookie }, body: JSON.stringify(BODY) });
  const text = await res.text();
  return { status: res.status, text, events: res.headers.get("content-type")?.includes("event-stream") ? parseSse(text) : [], body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
};

const useAllCredits = (app: App, userId: string) =>
  app.ctx.db
    .prepare("INSERT INTO ai_usage (user_id, month, requests, updated_at) VALUES (?, ?, ?, ?)")
    .run(userId, new Date().toISOString().slice(0, 7), PLANS.free.limits.aiCreditsPerMonth, Date.now());

const creditsUsed = (app: App, userId: string) =>
  Number((app.ctx.db.prepare("SELECT requests FROM ai_usage WHERE user_id = ?").get(userId) as { requests?: number } | undefined)?.requests ?? 0);

describe("BYOK storage", () => {
  it("round-trips the key through AES-256-GCM, bound to its user", () => {
    const db = openDatabase(":memory:");
    const repos = createRepos(db);
    const a = repos.users.create({ email: "a@example.com", passwordHash: "x", displayName: "A" });
    const b = repos.users.create({ email: "b@example.com", passwordHash: "x", displayName: "B" });
    const repo = byokRepo(db, createSecretBox(SECRET));
    const saved = repo.save(a.id, USER_KEY);
    expect(saved).toMatchObject({ present: true, last4: "WXyz", alwaysUse: false, lastUsedAt: null, lastError: null });
    expect(JSON.stringify(saved)).not.toContain(USER_KEY);

    const row = db.prepare("SELECT * FROM ai_byok WHERE user_id = ?").get(a.id) as Record<string, unknown>;
    expect(String(row.key_enc)).toMatch(/^v1\./);
    expect(String(row.key_enc)).not.toContain("userOwnKey");
    expect(repo.load(a.id)).toEqual({ key: USER_KEY, alwaysUse: false });

    // A ciphertext copied to another user's row does not decrypt (AAD), and is reported as unreadable.
    db.prepare("INSERT INTO ai_byok (user_id, key_enc, key_last4, created_at) VALUES (?, ?, ?, ?)").run(b.id, row.key_enc as string, "WXyz", 1);
    expect(repo.load(b.id)).toBeNull();
    expect(repo.summary(b.id).lastError).toMatch(/can't be read/);

    // A different server secret can't read it either.
    expect(byokRepo(db, createSecretBox(`${SECRET}-rotated`)).load(a.id)).toBeNull();

    expect(repo.setAlwaysUse(a.id, true)).toBe(true);
    expect(repo.load(a.id)?.alwaysUse).toBe(true);
    // Replacing the key keeps the choice and clears the history.
    repo.markFailed(a.id, `HTTP 401 for ${USER_KEY}`);
    expect(repo.summary(a.id).lastError).toBe("HTTP 401 for sk-ant-[redacted]");
    const replaced = repo.save(a.id, USER_KEY.replace("WXyz", "abcd"));
    expect(replaced).toMatchObject({ last4: "abcd", alwaysUse: true, lastError: null });
    expect(repo.remove(a.id)).toBe(true);
    expect(repo.summary(a.id).present).toBe(false);
    expect(repo.setAlwaysUse(a.id, true)).toBe(false);
    db.close();
  });

  it("refuses to store anything without an encryption secret", () => {
    const db = openDatabase(":memory:");
    const repo = byokRepo(db, createSecretBox(undefined));
    expect(repo.available).toBe(false);
    expect(() => repo.save("u", USER_KEY)).toThrow();
    db.close();
  });

  it("maps key-check and chat failures to clear, key-free messages", () => {
    expect(keyCheckFailure(apiError(401))).toMatchObject({ reason: "rejected", message: expect.stringContaining("HTTP 401") });
    expect(keyCheckFailure(apiError(403)).reason).toBe("rejected");
    expect(keyCheckFailure(apiError(429)).reason).toBe("unverified");
    expect(keyCheckFailure(apiError(500)).reason).toBe("unverified");
    expect(keyCheckFailure(new Anthropic.APIConnectionError({ message: "down" })).reason).toBe("unverified");

    expect(ownKeyFailure(apiError(401))).toMatchObject({ code: "byok_rejected", record: true });
    expect(ownKeyFailure(apiError(429))).toMatchObject({ code: "byok_rate_limited", record: true });
    expect(ownKeyFailure(apiError(400))).toMatchObject({ code: "byok_bad_request", record: true });
    expect(ownKeyFailure(apiError(529))).toMatchObject({ code: "byok_error", record: true });
    expect(ownKeyFailure(new Anthropic.APIConnectionError({ message: "down" }))).toMatchObject({ code: "byok_unreachable", record: true });
    expect(ownKeyFailure(new Error("bug"))).toMatchObject({ code: "internal", record: false });

    expect(redactKeys(`key ${USER_KEY} and sk-ant-admin01-xyz`)).toBe("key sk-ant-[redacted] and sk-ant-[redacted]");
  });
});

describe("/api/ai/byok", () => {
  let app: App;
  afterEach(() => app.close());

  it("is for signed-in users only", async () => {
    app = await startApp();
    const guest = new TestClient(app.base);
    expect((await guest.get("/api/ai/byok")).status).toBe(401);
    expect((await guest.put("/api/ai/byok", { apiKey: USER_KEY })).status).toBe(401);
    expect((await guest.request("PATCH", "/api/ai/byok", { alwaysUse: true })).status).toBe(401);
    expect((await guest.del("/api/ai/byok")).status).toBe(401);
    expect((await guest.get("/api/ai/status")).body.byok).toBeNull();
    expect(app.checked).toEqual([]);
  });

  it("validates the format before any live check, without echoing the value", async () => {
    app = await startApp();
    const { c } = await signedIn(app);
    for (const apiKey of ["sk-proj-abcdefghijklmnopqrstuvwxyz", "sk-ant-short", `${USER_KEY} extra`, 12345, ""]) {
      const res = await c.put("/api/ai/byok", { apiKey });
      expect(res.status).toBe(400);
      if (typeof apiKey === "string" && apiKey) expect(JSON.stringify(res.body)).not.toContain(apiKey);
    }
    expect((await c.put("/api/ai/byok", { apiKey: "sk-proj-abcdefghijklmnopqrstuvwxyz" })).body.error).toMatch(/starts with sk-ant-/);
    expect(app.checked).toEqual([]);
    expect((await c.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("checks the key live, and keeps nothing when Anthropic rejects it or can't be reached", async () => {
    let answer: KeyCheck = { ok: false, reason: "rejected", message: "Anthropic rejected this key (HTTP 401)." };
    app = await startApp({ check: async () => answer, saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    const rejected = await c.put("/api/ai/byok", { apiKey: USER_KEY });
    expect(rejected.status).toBe(422);
    expect(rejected.body).toMatchObject({ code: "byok_rejected", error: expect.stringContaining("HTTP 401") });
    answer = { ok: false, reason: "unverified", message: "Couldn't reach Anthropic to check the key." };
    const unverified = await c.put("/api/ai/byok", { apiKey: USER_KEY });
    expect(unverified.status).toBe(502);
    expect(unverified.body.code).toBe("byok_unverified");
    expect(app.checked).toEqual([USER_KEY, USER_KEY]);
    expect((await c.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("saves, shows only last4, toggles always-use, and removes", async () => {
    app = await startApp();
    const { c } = await signedIn(app);
    const saved = await c.put("/api/ai/byok", { apiKey: `  ${USER_KEY}  ` });
    expect(saved.status).toBe(200);
    expect(app.checked).toEqual([USER_KEY]);
    expect(saved.body).toMatchObject({ available: true, present: true, last4: "WXyz", alwaysUse: false, lastUsedAt: null, lastError: null });
    expect(saved.body.addedAt).toBeGreaterThan(0);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    const got = await c.get("/api/ai/byok");
    expect(got.body).toEqual(saved.body);
    expect(JSON.stringify(got.body)).not.toContain("userOwnKey");
    expect((await c.get("/api/ai/status")).body.byok).toEqual({ available: true, present: true, alwaysUse: false });

    expect((await c.request("PATCH", "/api/ai/byok", { alwaysUse: "yes" })).status).toBe(400);
    const on = await c.request("PATCH", "/api/ai/byok", { alwaysUse: true });
    expect(on.body.alwaysUse).toBe(true);
    expect((await c.get("/api/ai/status")).body.byok.alwaysUse).toBe(true);

    expect((await c.del("/api/ai/byok")).status).toBe(204);
    expect((await c.get("/api/ai/byok")).body).toMatchObject({ present: false, last4: null, alwaysUse: false });
    expect((await c.request("PATCH", "/api/ai/byok", { alwaysUse: true })).body.code).toBe("byok_missing");
  });

  it("is unavailable without KEY_ENCRYPTION_SECRET", async () => {
    app = await startApp({ secret: undefined });
    const { c } = await signedIn(app);
    const res = await c.put("/api/ai/byok", { apiKey: USER_KEY });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("byok_unavailable");
    expect(res.body.error).toContain("KEY_ENCRYPTION_SECRET");
    expect(app.checked).toEqual([]);
    expect((await c.get("/api/ai/byok")).body).toMatchObject({ available: false, present: false });
    expect((await c.get("/api/ai/status")).body.byok).toEqual({ available: false, present: false, alwaysUse: false });
  });

  it("rate-limits saves per user", async () => {
    app = await startApp({ saveLimit: { windowMs: 60_000, max: 2 } });
    const { c } = await signedIn(app);
    expect((await c.put("/api/ai/byok", { apiKey: USER_KEY })).status).toBe(200);
    expect((await c.put("/api/ai/byok", { apiKey: USER_KEY })).status).toBe(200);
    const third = await c.put("/api/ai/byok", { apiKey: USER_KEY });
    expect(third.status).toBe(429);
    expect(third.body.code).toBe("rate_limited");
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(app.checked).toHaveLength(2);
  });
});

describe("/api/ai/chat routing with an own key", () => {
  let app: App;
  afterEach(() => app.close());

  it("uses plan credits and the server key while credits remain", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "text", "done"]);
    expect(res.events[0].data.using).toBe("plan");
    expect(res.events[1].data.delta).toBe("Server answer.");
    expect(app.serverRequests).toHaveLength(1);
    expect(app.ownKeys).toEqual([]);
    expect(creditsUsed(app, user.id)).toBe(1);
  });

  it("switches to the user's key once credits are used up, spending no credits", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    useAllCredits(app, user.id);
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "text", "done"]);
    expect(res.events[0].data.using).toBe("own_key");
    expect(res.events[1].data.delta).toBe("Own-key answer.");
    expect(app.ownKeys).toEqual([USER_KEY]);
    expect(app.serverRequests).toHaveLength(0);
    expect(creditsUsed(app, user.id)).toBe(PLANS.free.limits.aiCreditsPerMonth);
    // Same model and settings as the server's; nothing about the model reaches the browser.
    expect(app.ownRequests[0].model).toBe(SETTINGS.model);
    expect(res.text).not.toContain("claude");
    expect((await c.get("/api/ai/byok")).body.lastUsedAt).toBeGreaterThan(0);
  });

  it("offers a key in the 402 when credits are used up and there is none", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    useAllCredits(app, user.id);
    const res = await chat(app, c);
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ code: "credits_exhausted", byok: { available: true, present: false } });
  });

  it("always uses the user's key when they ask for it", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    await c.request("PATCH", "/api/ai/byok", { alwaysUse: true });
    const res = await chat(app, c);
    expect(res.events[0].data.using).toBe("own_key");
    expect(app.serverRequests).toHaveLength(0);
    expect(app.ownKeys).toEqual([USER_KEY]);
    expect(creditsUsed(app, user.id)).toBe(0);
  });

  it("answers with the user's key when the server has none", async () => {
    app = await startApp({ withServerKey: false });
    const { c } = await signedIn(app);
    expect((await c.get("/api/ai/status")).body.enabled).toBe(false);
    expect((await chat(app, c)).body.code).toBe("ai_disabled");
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    expect((await c.get("/api/ai/status")).body.enabled).toBe(true);
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "text", "done"]);
    expect(app.ownKeys).toEqual([USER_KEY]);
  });

  for (const [status, code] of [
    [401, "byok_rejected"],
    [429, "byok_rate_limited"],
    [500, "byok_error"],
  ] as const) {
    it(`reports a failing user key (HTTP ${status}) clearly and never falls back to the server key`, async () => {
      app = await startApp({ own: () => failingClient(apiError(status)) });
      const { c, user } = await signedIn(app);
      await c.put("/api/ai/byok", { apiKey: USER_KEY });
      useAllCredits(app, user.id);
      const res = await chat(app, c);
      const last = res.events.at(-1)!;
      expect(last.event).toBe("error");
      expect(last.data).toMatchObject({ code, using: "own_key", message: expect.stringContaining(`HTTP ${status}`) });
      expect(app.serverRequests).toHaveLength(0);
      expect(creditsUsed(app, user.id)).toBe(PLANS.free.limits.aiCreditsPerMonth);
      const after = (await c.get("/api/ai/byok")).body;
      expect(after.lastError).toContain(`HTTP ${status}`);
      expect(after.lastErrorAt).toBeGreaterThan(0);
      expect(after.lastUsedAt).toBeNull();
    });
  }

  it("never puts the key in a response, stream or log line", async () => {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      }),
    );
    try {
      // The own client fails with an error whose text carries the key, then with a plain bug.
      let n = 0;
      app = await startApp({ own: (key) => failingClient(n++ === 0 ? apiError(401) : new Error(`bug while using ${key}`)) });
      const { c, user } = await signedIn(app);
      const bodies: string[] = [];
      const keep = (r: { body: unknown }) => bodies.push(JSON.stringify(r.body ?? null));
      keep(await c.put("/api/ai/byok", { apiKey: "sk-ant-bad" }));
      keep(await c.put("/api/ai/byok", { apiKey: USER_KEY }));
      keep(await c.get("/api/ai/byok"));
      keep(await c.get("/api/ai/status"));
      useAllCredits(app, user.id);
      bodies.push((await chat(app, c)).text);
      bodies.push((await chat(app, c)).text);
      keep(await c.get("/api/ai/byok"));
      keep(await c.request("PATCH", "/api/ai/byok", { alwaysUse: true }));
      for (const text of [...bodies, ...lines]) {
        expect(text).not.toContain(USER_KEY);
        expect(text).not.toContain("userOwnKey");
      }
      // The bug was logged, redacted.
      expect(lines.some((l) => l.includes("own-key request failed") && l.includes("sk-ant-[redacted]"))).toBe(true);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("BYOK with an unreadable saved key", () => {
  let app: App;
  beforeEach(async () => {
    app = await startApp({ withServerKey: false });
  });
  afterEach(() => app.close());

  it("says to add the key again instead of failing obscurely", async () => {
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    app.ctx.db.prepare("UPDATE ai_byok SET key_enc = ? WHERE user_id = ?").run("v1.AAAA.BBBB.CCCC", user.id);
    const res = await chat(app, c);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("byok_unreadable");
    expect(creditsUsed(app, user.id)).toBe(0);
    expect((await c.get("/api/ai/byok")).body.lastError).toMatch(/Add your key again/);
  });
});
