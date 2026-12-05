import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authRouter } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { openDatabase } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { createSecretBox } from "../security/secretBox.js";
import { fakeMarket, scriptedClient } from "../test/aiFakes.js";
import { TestClient, verifyEmail } from "../test/harness.js";
import { byokRepo, keyCheckFailure, ownKeyFailure, redactKeys, type KeyCheck, type KeyTarget } from "./byok.js";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { loadMigrations, migrate } from "../db/migrate.js";
import { fakeTransport, textCompletion } from "../test/providerFakes.js";
import type { HttpTransport } from "./providers/netGuard.js";
import { EFFORT_UNSUPPORTED_NOTE, type ChatClient } from "./chat.js";
import { OPENAI_MAX_TOKENS, OPENAI_REASONING_MAX_TOKENS } from "./providers/openaiCompat.js";
import { aiRouter, type AiRouterDeps } from "./routes.js";
import { aiSettingsFromEnv, type AiSettings } from "./settings.js";

const SECRET = "byok-test-secret-byok-test-secret-0123456789";
const USER_KEY = "sk-ant-api03-userOwnKeyAbcdefghijklmnopqrstuvwxyz0123456789-WXyz";
const SETTINGS: AiSettings = { apiKey: "server-key", model: "claude-opus-5-5", effort: "medium", maxTurns: 4, maxTokens: 64_000, perMinute: 100, freeMaxTokens: 8000, freeMonthlyCap: 1000 };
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
  check?: (target: KeyTarget) => Promise<KeyCheck>;
  own?: (key: string) => ChatClient;
  saveLimit?: AiRouterDeps["byokSaveLimit"];
  http?: HttpTransport;
  resolveHost?: AiRouterDeps["resolveHost"];
  production?: boolean;
  allowCustomBaseUrl?: boolean;
  /** Server key on an OpenAI-compatible provider (e.g. Novita) instead of the scripted Anthropic client. */
  serverSettings?: Partial<AiSettings>;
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
  const targets: KeyTarget[] = [];
  const withServerKey = opts.withServerKey ?? true;
  const app = express();
  app.use("/api/auth", authRouter(ctx));
  app.use(
    "/api/ai",
    aiRouter(ctx, {
      settings: { ...SETTINGS, apiKey: withServerKey ? "server-key" : undefined, ...(opts.serverSettings ?? {}) },
      client: withServerKey && !opts.serverSettings ? server.client : undefined,
      market: fakeMarket(),
      encryptionSecret: "secret" in opts ? opts.secret : SECRET,
      ownClient: (key) => {
        ownKeys.push(key);
        return opts.own ? opts.own(key) : ownRequests.client;
      },
      checkKey: async (target) => {
        checked.push(target.key);
        targets.push(target);
        return opts.check ? opts.check(target) : { ok: true, models: null };
      },
      byokSaveLimit: opts.saveLimit,
      http: opts.http ?? (async () => {
        throw new Error("no network in tests");
      }),
      resolveHost: opts.resolveHost ?? (async () => ["93.184.216.34"]),
      production: opts.production ?? false,
      allowCustomBaseUrl: opts.allowCustomBaseUrl,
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
    targets,
    close: () => new Promise<void>((resolve) => http.close(() => (db.close(), resolve()))),
  };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function signedIn(app: App) {
  const c = new TestClient(app.base);
  await c.register();
  verifyEmail(app.ctx, "trader@example.com");
  const user = app.ctx.repos.users.findByEmail("trader@example.com")!;
  return { c, user };
}

const chat = async (app: App, c: TestClient) => {
  const res = await fetch(`${app.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: c.cookie }, body: JSON.stringify(BODY) });
  const text = await res.text();
  return { status: res.status, text, events: res.headers.get("content-type")?.includes("event-stream") ? parseSse(text) : [], body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
};

/** The account has spent its one free AI request. */
const useFreeRequest = (app: App, userId: string) => app.ctx.db.prepare("UPDATE users SET ai_free_used_at = ? WHERE id = ?").run(Date.now(), userId);

/** 1 once the account's free request is spent, else 0. */
const freeUsed = (app: App, userId: string) =>
  app.ctx.db.prepare("SELECT ai_free_used_at AS at FROM users WHERE id = ?").get(userId)?.at == null ? 0 : 1;

describe("BYOK storage", () => {
  it("round-trips the key through AES-256-GCM, bound to its user", () => {
    const db = openDatabase(":memory:");
    const repos = createRepos(db);
    const a = repos.users.create({ email: "a@example.com", passwordHash: "x", displayName: "A" });
    const b = repos.users.create({ email: "b@example.com", passwordHash: "x", displayName: "B" });
    const repo = byokRepo(db, createSecretBox(SECRET));
    const anthropic = (key: string) => ({ provider: "anthropic", label: "Anthropic", baseUrl: null, model: null, key });
    const saved = repo.save(a.id, anthropic(USER_KEY));
    expect(saved).toMatchObject({ present: true, last4: "WXyz", alwaysUse: false, lastUsedAt: null, lastError: null });
    expect(JSON.stringify(saved)).not.toContain(USER_KEY);

    const row = db.prepare("SELECT * FROM ai_byok_keys WHERE user_id = ?").get(a.id) as Record<string, unknown>;
    expect(String(row.key_enc)).toMatch(/^v1\./);
    expect(String(row.key_enc)).not.toContain("userOwnKey");
    expect(repo.load(a.id)).toEqual({ provider: "anthropic", label: "Anthropic", baseUrl: null, model: null, effort: null, key: USER_KEY, alwaysUse: false });

    // A ciphertext copied to another user's row does not decrypt (AAD), and is reported as unreadable.
    db.prepare("INSERT INTO ai_byok_keys (user_id, provider, label, key_enc, key_last4, active, created_at) VALUES (?, 'anthropic', 'Anthropic', ?, ?, 1, ?)").run(b.id, row.key_enc as string, "WXyz", 1);
    expect(repo.load(b.id)).toBeNull();
    expect(repo.summary(b.id).lastError).toMatch(/can't be read/);

    // A different server secret can't read it either.
    expect(byokRepo(db, createSecretBox(`${SECRET}-rotated`)).load(a.id)).toBeNull();

    expect(repo.setAlwaysUse(a.id, true)).toBe(true);
    expect(repo.load(a.id)?.alwaysUse).toBe(true);
    // Replacing the key keeps the choice and clears the history.
    repo.markFailed(a.id, "anthropic", `HTTP 401 for ${USER_KEY}`);
    expect(repo.summary(a.id).lastError).toBe("HTTP 401 for sk-ant-[redacted]");
    const replaced = repo.save(a.id, anthropic(USER_KEY.replace("WXyz", "abcd")));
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
    expect(() => repo.save("u", { provider: "anthropic", label: "Anthropic", baseUrl: null, model: null, key: USER_KEY })).toThrow();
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
    const { models: _models, ...savedView } = saved.body;
    expect(got.body).toEqual(savedView);
    expect(JSON.stringify(got.body)).not.toContain("userOwnKey");
    expect((await c.get("/api/ai/status")).body.byok).toEqual({ available: true, present: true, alwaysUse: false, provider: "Anthropic" });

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
    expect((await c.get("/api/ai/status")).body.byok).toEqual({ available: false, present: false, alwaysUse: false, provider: null });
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

  it("uses the free request and the server key while the account still has it", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "text", "done"]);
    expect(res.events[0].data.using).toBe("free");
    expect(res.events[1].data.delta).toBe("Server answer.");
    expect(app.serverRequests).toHaveLength(1);
    expect(app.ownKeys).toEqual([]);
    expect(freeUsed(app, user.id)).toBe(1);
  });

  it("switches to the user's key once the free request is used", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    useFreeRequest(app, user.id);
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "text", "done"]);
    expect(res.events[0].data.using).toBe("own_key");
    expect(res.events[1].data.delta).toBe("Own-key answer.");
    expect(app.ownKeys).toEqual([USER_KEY]);
    expect(app.serverRequests).toHaveLength(0);
    expect(freeUsed(app, user.id)).toBe(1);
    // Same model and settings as the server's; nothing about the model reaches the browser.
    expect(app.ownRequests[0].model).toBe(SETTINGS.model);
    expect(res.text).not.toContain("claude");
    expect((await c.get("/api/ai/byok")).body.lastUsedAt).toBeGreaterThan(0);
  });

  it("offers a key in the 402 when the free request is used and there is none", async () => {
    app = await startApp();
    const { c, user } = await signedIn(app);
    useFreeRequest(app, user.id);
    const res = await chat(app, c);
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ code: "free_used", byok: { available: true, present: false } });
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
    expect(freeUsed(app, user.id)).toBe(0);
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
      useFreeRequest(app, user.id);
      const res = await chat(app, c);
      const last = res.events.at(-1)!;
      expect(last.event).toBe("error");
      expect(last.data).toMatchObject({ code, using: "own_key", message: expect.stringContaining(`HTTP ${status}`) });
      expect(app.serverRequests).toHaveLength(0);
      expect(freeUsed(app, user.id)).toBe(1);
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
      useFreeRequest(app, user.id);
      bodies.push((await chat(app, c)).text);
      bodies.push((await chat(app, c)).text);
      keep(await c.get("/api/ai/byok"));
      keep(await c.request("PATCH", "/api/ai/byok", { alwaysUse: true }));
      for (const text of [...bodies, ...lines]) {
        expect(text).not.toContain(USER_KEY);
        expect(text).not.toContain("userOwnKey");
      }
      // The bug was logged, redacted.
      expect(lines.some((l) => l.includes("own-key request failed") && l.includes("[redacted]"))).toBe(true);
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
    app.ctx.db.prepare("UPDATE ai_byok_keys SET key_enc = ? WHERE user_id = ?").run("v1.AAAA.BBBB.CCCC", user.id);
    const res = await chat(app, c);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("byok_unreadable");
    expect(freeUsed(app, user.id)).toBe(0);
    expect((await c.get("/api/ai/byok")).body.lastError).toMatch(/Add your key again/);
  });
});

// ---- Other providers ------------------------------------------------------------------------------

const OR_KEY = "sk-or-v1-0123456789abcdef0123456789abcdef0123";
const okModels = (models: string[] | null) => async (): Promise<KeyCheck> => ({ ok: true, models });

describe("BYOK for OpenAI-compatible providers", () => {
  let app: App;
  afterEach(() => app.close());

  it("lists the presets and saves an OpenRouter key with a model from its list", async () => {
    app = await startApp({ check: okModels(["acme/model-1", "acme/model-2"]) });
    const { c } = await signedIn(app);
    const view = (await c.get("/api/ai/byok")).body;
    expect(view.providers.map((p: { id: string }) => p.id)).toEqual(
      expect.arrayContaining(["anthropic", "openai", "openrouter", "novita", "aimlapi", "groq", "together", "deepseek", "mistral", "gemini", "xai", "custom"]),
    );
    expect(view.providers.find((p: { id: string }) => p.id === "aimlapi").label).toBe("AI/ML API (aimlapi.com)");
    expect(view.providers.find((p: { id: string }) => p.id === "custom").help).toMatch(/OpenAI-compatible \/chat\/completions/);

    const saved = await c.put("/api/ai/byok", { provider: "openrouter", apiKey: OR_KEY, model: "acme/model-2" });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ present: true, provider: "openrouter", providerLabel: "OpenRouter", model: "acme/model-2", last4: OR_KEY.slice(-4), models: ["acme/model-1", "acme/model-2"] });
    expect(JSON.stringify(saved.body)).not.toContain(OR_KEY);
    expect(app.targets[0]).toMatchObject({ kind: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", headers: { "X-Title": "Depthbeam" }, model: "acme/model-2" });
    expect((await c.get("/api/ai/status")).body.byok).toMatchObject({ present: true, provider: "OpenRouter" });
  });

  it("requires a model, and one the key lists", async () => {
    app = await startApp({ check: okModels(["acme/model-1"]), saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    expect((await c.put("/api/ai/byok", { provider: "groq", apiKey: OR_KEY })).body.code).toBe("byok_model_required");
    const unknown = await c.put("/api/ai/byok", { provider: "groq", apiKey: OR_KEY, model: "acme/other" });
    expect(unknown.status).toBe(422);
    expect(unknown.body.code).toBe("byok_model_unknown");
    expect((await c.put("/api/ai/byok", { provider: "groq", apiKey: "has spaces in it", model: "m" })).status).toBe(400);
    expect((await c.put("/api/ai/byok", { provider: "nope", apiKey: OR_KEY, model: "m" })).body.code).toBe("byok_provider");
    expect((await c.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("tests a connection (new or saved key) and returns the model list", async () => {
    let answer: KeyCheck = { ok: true, models: ["m1", "m2"] };
    app = await startApp({ check: async () => answer, saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    const tested = await c.request("POST", "/api/ai/byok/test", { provider: "together", apiKey: OR_KEY });
    expect(tested.body).toEqual({ ok: true, provider: "together", models: ["m1", "m2"] });
    expect((await c.get("/api/ai/byok")).body.present).toBe(false); // testing saves nothing
    expect((await c.request("POST", "/api/ai/byok/test", { provider: "together" })).body.code).toBe("byok_key_required");
    await c.put("/api/ai/byok", { provider: "together", apiKey: OR_KEY, model: "m1" });
    expect((await c.request("POST", "/api/ai/byok/test", { provider: "together" })).body.models).toEqual(["m1", "m2"]);
    expect(app.checked.at(-1)).toBe(OR_KEY);
    answer = { ok: false, reason: "needs_model", message: "Type the model id" };
    expect((await c.request("POST", "/api/ai/byok/test", { provider: "together" })).body).toMatchObject({ code: "byok_model_required" });
  });

  it("changes only the model without the key, and never points a saved key at a new base URL", async () => {
    app = await startApp({ check: okModels(null), saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    await c.put("/api/ai/byok", { provider: "custom", baseUrl: "https://llm.example.com/v1", apiKey: OR_KEY, model: "m1" });
    expect(app.checked).toHaveLength(1);
    const changed = await c.put("/api/ai/byok", { provider: "custom", baseUrl: "https://llm.example.com/v1/", model: "m2" });
    expect(changed.body).toMatchObject({ model: "m2", providerLabel: "llm.example.com" });
    expect(app.checked).toHaveLength(1); // no request for a model change
    const moved = await c.put("/api/ai/byok", { provider: "custom", baseUrl: "https://evil.example.net/v1", model: "m2" });
    expect(moved.status).toBe(400);
    expect(moved.body.code).toBe("byok_key_required");
    expect((await c.request("POST", "/api/ai/byok/test", { provider: "custom", baseUrl: "https://evil.example.net/v1" })).body.code).toBe("byok_key_required");
    expect(app.checked).toHaveLength(1);
  });

  it("checks a custom base URL's shape and DNS before contacting it", async () => {
    let dns = ["10.0.0.8"];
    app = await startApp({ resolveHost: async () => dns, production: true, saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    const body = (baseUrl: string) => ({ provider: "custom", baseUrl, apiKey: OR_KEY, model: "m" });
    expect((await c.put("/api/ai/byok", body("http://localhost:11434/v1"))).body.code).toBe("byok_base_url");
    expect((await c.put("/api/ai/byok", body("https://169.254.169.254/v1"))).body.code).toBe("byok_base_url");
    const privateDns = await c.put("/api/ai/byok", body("https://rebind.example.com/v1"));
    expect(privateDns.status).toBe(422);
    expect(privateDns.body).toMatchObject({ code: "byok_base_url", error: expect.stringContaining("private") });
    expect(app.checked).toEqual([]);
    dns = ["93.184.216.34"];
    expect((await c.put("/api/ai/byok", body("https://rebind.example.com/v1"))).status).toBe(200);
  });

  it("hides and refuses Custom when BYOK_ALLOW_CUSTOM_BASE_URL is off", async () => {
    app = await startApp({ allowCustomBaseUrl: false });
    const { c } = await signedIn(app);
    const view = (await c.get("/api/ai/byok")).body;
    expect(view.customAllowed).toBe(false);
    expect(view.providers.some((p: { id: string }) => p.id === "custom")).toBe(false);
    expect((await c.put("/api/ai/byok", { provider: "custom", baseUrl: "https://llm.example.com/v1", apiKey: OR_KEY, model: "m" })).body.code).toBe("byok_provider");
  });

  it("keeps a key per provider, switches the active one, and falls back to another on removal", async () => {
    app = await startApp({ check: okModels(null), saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    await c.put("/api/ai/byok", { provider: "deepseek", apiKey: OR_KEY, model: "deepseek-chat" });
    let view = (await c.get("/api/ai/byok")).body;
    expect(view.provider).toBe("deepseek");
    expect(view.saved.map((s: { provider: string; active: boolean }) => [s.provider, s.active])).toEqual([["deepseek", true], ["anthropic", false]]);
    view = (await c.request("PATCH", "/api/ai/byok", { active: "anthropic" })).body;
    expect(view.provider).toBe("anthropic");
    expect((await c.request("PATCH", "/api/ai/byok", { active: "groq" })).body.code).toBe("byok_missing");
    expect((await c.del("/api/ai/byok/anthropic")).status).toBe(204);
    view = (await c.get("/api/ai/byok")).body;
    expect(view.provider).toBe("deepseek");
    expect(view.saved).toHaveLength(1);
  });
});

describe("/api/ai/chat with an OpenAI-compatible key", () => {
  let app: App;
  afterEach(() => app.close());

  async function withOpenRouter(handler: Parameters<typeof fakeTransport>[0]) {
    const fake = fakeTransport(handler);
    app = await startApp({ http: fake.transport, check: okModels(null) });
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { provider: "openrouter", apiKey: OR_KEY, model: "acme/model-1" });
    return { c, user, requests: fake.requests };
  }

  it("uses the free request first, then the user's provider, and names it", async () => {
    const { c, user, requests } = await withOpenRouter(() => ({ body: textCompletion("Own provider answer.", { usage: { prompt_tokens: 120, completion_tokens: 30 } }) }));
    const plan = await chat(app, c);
    expect(plan.events[0].data).toEqual({ free: expect.any(Object), using: "free" });
    expect(requests).toHaveLength(0);

    useFreeRequest(app, user.id);
    const own = await chat(app, c);
    expect(own.events.map((e) => e.event)).toEqual(["meta", "text", "text", "done"]);
    expect(own.events[0].data).toMatchObject({ using: "own_key", provider: "OpenRouter", model: "acme/model-1" });
    expect(own.events.at(-1)!.data.usage).toEqual({ inputTokens: 120, outputTokens: 30 });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(requests[0].headers.authorization).toBe(`Bearer ${OR_KEY}`);
    expect(app.serverRequests).toHaveLength(1);
    expect(freeUsed(app, user.id)).toBe(1);
    expect(own.text).not.toContain(SETTINGS.model);
  });

  it("always uses the user's provider when asked", async () => {
    const { c, user, requests } = await withOpenRouter(() => ({ body: textCompletion("Mine.") }));
    await c.request("PATCH", "/api/ai/byok", { alwaysUse: true });
    const res = await chat(app, c);
    expect(res.events[0].data.using).toBe("own_key");
    expect(requests).toHaveLength(1);
    expect(app.serverRequests).toHaveLength(0);
    expect(freeUsed(app, user.id)).toBe(0);
    // No usage reported by the provider: none is shown.
    expect(res.events.at(-1)!.data.usage).toBeUndefined();
  });

  it("reports a failing provider key, redacted, and never falls back to the server key", async () => {
    const { c, user } = await withOpenRouter(() => ({ status: 401, body: JSON.stringify({ error: { message: `Invalid key ${OR_KEY}`, code: 401 } }) }));
    useFreeRequest(app, user.id);
    const res = await chat(app, c);
    const last = res.events.at(-1)!;
    expect(last.event).toBe("error");
    expect(last.data).toMatchObject({ code: "byok_rejected", using: "own_key", provider: "OpenRouter", message: expect.stringContaining("OpenRouter rejected your API key (HTTP 401)") });
    expect(res.text).not.toContain(OR_KEY);
    expect(app.serverRequests).toHaveLength(0);
    const after = (await c.get("/api/ai/byok")).body;
    expect(after.lastError).toContain("HTTP 401");
    expect(after.lastError).not.toContain(OR_KEY);
  });

  it("answers without tools, with a note, when the model can't take them", async () => {
    const { c, user } = await withOpenRouter((req) =>
      req.json?.tools ? { status: 404, body: JSON.stringify({ error: { message: "No endpoints found that support tool use." } }) } : { body: textCompletion("Plain answer.") },
    );
    useFreeRequest(app, user.id);
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "notice", "text", "text", "done"]);
    expect(res.events[1].data.message).toMatch(/chart actions .* are unavailable/);
  });

  it("uses the user's chosen Anthropic model for an Anthropic key, and names it", async () => {
    app = await startApp({ check: okModels(["claude-own-pick"]) });
    const { c, user } = await signedIn(app);
    await c.put("/api/ai/byok", { provider: "anthropic", apiKey: USER_KEY, model: "claude-own-pick" });
    useFreeRequest(app, user.id);
    const res = await chat(app, c);
    expect(res.events[0].data).toMatchObject({ using: "own_key", provider: "Anthropic", model: "claude-own-pick" });
    expect(app.ownRequests[0].model).toBe("claude-own-pick");
  });
});

describe("model and effort per saved key", () => {
  let app: App | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("stores an effort per key and changes model and effort without the key (repo)", () => {
    const db = openDatabase(":memory:");
    const user = createRepos(db).users.create({ email: "a@example.com", passwordHash: "x", displayName: "A" });
    const repo = byokRepo(db, createSecretBox(SECRET));
    repo.save(user.id, { provider: "openrouter", label: "OpenRouter", baseUrl: null, model: "acme/m1", effort: "high", key: OR_KEY });
    repo.save(user.id, { provider: "anthropic", label: "Anthropic", baseUrl: null, model: null, key: USER_KEY });
    expect(repo.summary(user.id).saved.map((s) => [s.provider, s.model, s.effort, s.active])).toEqual([
      ["anthropic", null, null, true],
      ["openrouter", "acme/m1", "high", false],
    ]);
    // Changing the choice touches neither the key nor which key is active.
    const before = db.prepare("SELECT key_enc FROM ai_byok_keys WHERE provider = 'openrouter'").get() as { key_enc: string };
    expect(repo.setChoice(user.id, "openrouter", { effort: "low" })).toBe(true);
    expect(repo.setChoice(user.id, "openrouter", { model: "acme/m2" })).toBe(true);
    expect(repo.setChoice(user.id, "groq", { effort: "low" })).toBe(false);
    expect(repo.saved(user.id, "openrouter")).toMatchObject({ model: "acme/m2", effort: "low", active: false });
    expect(repo.loadProvider(user.id, "openrouter")).toMatchObject({ model: "acme/m2", effort: "low", key: OR_KEY });
    expect((db.prepare("SELECT key_enc FROM ai_byok_keys WHERE provider = 'openrouter'").get() as { key_enc: string }).key_enc).toBe(before.key_enc);
    expect(repo.summary(user.id)).toMatchObject({ provider: "anthropic", effort: null });
    repo.setChoice(user.id, "openrouter", { effort: null });
    expect(repo.saved(user.id, "openrouter")?.effort).toBeNull();
    db.close();
  });

  it("lists each provider's effort levels, or none when it has no effort control", async () => {
    app = await startApp();
    const { c } = await signedIn(app);
    const providers = (await c.get("/api/ai/byok")).body.providers as { id: string; efforts: string[] | null; effortHelp: string | null }[];
    const of = (id: string) => providers.find((p) => p.id === id)!;
    expect(of("anthropic").efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(of("openrouter").efforts).toEqual(expect.arrayContaining(["low", "medium", "high"]));
    expect(of("isoquant").efforts).toEqual(["none", "low", "high", "max"]);
    expect(of("openai").effortHelp).toMatch(/Reasoning models/);
    expect(of("novita").efforts).toBeNull();
    expect(of("custom").effortHelp).toMatch(/Advanced/);
    // Only what the page needs: never how requests are built.
    expect(JSON.stringify(providers)).not.toContain("effortParam");
  });

  it("saves an effort with a key, and changes model and effort later without the key or a live check", async () => {
    app = await startApp({ check: okModels(["acme/model-1", "acme/model-2"]), saveLimit: { windowMs: 60_000, max: 10 } });
    const { c } = await signedIn(app);
    expect((await c.put("/api/ai/byok", { provider: "openrouter", apiKey: OR_KEY, model: "acme/model-1", effort: "bogus" })).body.code).toBe("byok_effort");
    expect(app.checked).toHaveLength(0); // refused before any request to the provider
    const saved = await c.put("/api/ai/byok", { provider: "openrouter", apiKey: OR_KEY, model: "acme/model-1", effort: "high" });
    expect(saved.body).toMatchObject({ provider: "openrouter", model: "acme/model-1", effort: "high" });
    expect(saved.body.saved[0]).toMatchObject({ provider: "openrouter", effort: "high" });
    expect(app.checked).toHaveLength(1);

    // PATCH the active key's effort, then another provider's model + effort; no key, no check.
    let view = (await c.request("PATCH", "/api/ai/byok", { effort: "low" })).body;
    expect(view).toMatchObject({ provider: "openrouter", effort: "low" });
    await c.put("/api/ai/byok", { apiKey: USER_KEY });
    view = (await c.request("PATCH", "/api/ai/byok", { provider: "openrouter", model: "acme/model-2", effort: "xhigh" })).body;
    expect(view.provider).toBe("anthropic"); // the active key stays active
    expect(view.saved.find((s: { provider: string }) => s.provider === "openrouter")).toMatchObject({ model: "acme/model-2", effort: "xhigh" });
    view = (await c.request("PATCH", "/api/ai/byok", { effort: "max" })).body;
    expect(view).toMatchObject({ provider: "anthropic", effort: "max" });
    expect((await c.request("PATCH", "/api/ai/byok", { effort: null })).body.effort).toBeNull();
    expect(app.checked).toHaveLength(2);

    // PUT without the key keeps working too, and keeps the effort unless sent.
    view = (await c.put("/api/ai/byok", { provider: "openrouter", model: "acme/model-1" })).body;
    expect(view).toMatchObject({ provider: "openrouter", model: "acme/model-1", effort: "xhigh" });
    view = (await c.put("/api/ai/byok", { provider: "openrouter", model: "acme/model-1", effort: null })).body;
    expect(view.effort).toBeNull();
    expect(app.checked).toHaveLength(2);

    // Refusals: a level the provider doesn't take, an empty model, an unknown or unsaved provider.
    expect((await c.request("PATCH", "/api/ai/byok", { provider: "openrouter", effort: "ultra" })).body.code).toBe("byok_effort");
    expect((await c.request("PATCH", "/api/ai/byok", { provider: "openrouter", model: null })).body.code).toBe("byok_model_required");
    expect((await c.request("PATCH", "/api/ai/byok", { provider: "openrouter", model: "bad model" })).status).toBe(400);
    expect((await c.request("PATCH", "/api/ai/byok", { provider: "groq", effort: "low" })).body.code).toBe("byok_missing");
    expect((await c.request("PATCH", "/api/ai/byok", {})).status).toBe(400);
  });

  it("refuses an effort for a provider without effort control", async () => {
    app = await startApp({ check: okModels(null) });
    const { c } = await signedIn(app);
    await c.put("/api/ai/byok", { provider: "novita", apiKey: OR_KEY, model: "zai-org/glm-5.3" });
    const res = await c.request("PATCH", "/api/ai/byok", { effort: "high" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "byok_effort", error: expect.stringContaining("no effort setting") });
  });
});

describe("/api/ai/chat with an own key's effort", () => {
  let app: App;
  afterEach(() => app.close());

  async function ownKey(provider: string, effort: string | null, handler: Parameters<typeof fakeTransport>[0] = () => ({ body: textCompletion("Answer.") })) {
    const fake = fakeTransport(handler);
    app = await startApp({ http: fake.transport, check: okModels(null) });
    const { c } = await signedIn(app);
    await c.put("/api/ai/byok", { provider, apiKey: provider === "anthropic" ? USER_KEY : OR_KEY, model: provider === "anthropic" ? null : "acme/model-1", effort });
    await c.request("PATCH", "/api/ai/byok", { alwaysUse: true });
    return { c, requests: fake.requests };
  }

  it("sends OpenRouter's reasoning object with a larger budget, and names the effort", async () => {
    const { c, requests } = await ownKey("openrouter", "high");
    const res = await chat(app, c);
    expect(res.events[0].data).toMatchObject({ using: "own_key", provider: "OpenRouter", model: "acme/model-1", effort: "high" });
    expect(requests[0].json).toMatchObject({ reasoning: { effort: "high", exclude: true }, max_tokens: OPENAI_REASONING_MAX_TOKENS });
    expect(requests[0].json).not.toHaveProperty("reasoning_effort");
  });

  it("sends reasoning_effort to OpenAI-style providers", async () => {
    const { c, requests } = await ownKey("openai", "minimal");
    await chat(app, c);
    expect(requests[0].json).toMatchObject({ reasoning_effort: "minimal", max_completion_tokens: OPENAI_REASONING_MAX_TOKENS });
  });

  it("sends nothing extra, at the default budget, when the effort is Default", async () => {
    const { c, requests } = await ownKey("openai", null);
    const res = await chat(app, c);
    expect(res.events[0].data.effort).toBeUndefined();
    expect(requests[0].json).not.toHaveProperty("reasoning_effort");
    expect(requests[0].json).toMatchObject({ max_completion_tokens: OPENAI_MAX_TOKENS });
  });

  it("answers at the model's default, with a note, when the model refuses the effort", async () => {
    const { c, requests } = await ownKey("openai", "high", (req) =>
      req.json?.reasoning_effort ? { status: 400, body: JSON.stringify({ error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model." } }) } : { body: textCompletion("Plain.") },
    );
    const res = await chat(app, c);
    expect(res.events.map((e) => e.event)).toEqual(["meta", "notice", "text", "text", "done"]);
    expect(res.events[1].data.message).toBe(EFFORT_UNSUPPORTED_NOTE);
    expect(requests).toHaveLength(2);
    expect((await c.get("/api/ai/byok")).body.lastError).toBeNull(); // not a key problem
  });

  it("uses the user's effort for an Anthropic key, and the analyst's default otherwise", async () => {
    let { c } = await ownKey("anthropic", "max");
    let res = await chat(app, c);
    expect(app.ownRequests[0].output_config).toEqual({ effort: "max" });
    expect(res.events[0].data).toMatchObject({ provider: "Anthropic", effort: "max" });
    await app.close();
    ({ c } = await ownKey("anthropic", null));
    res = await chat(app, c);
    expect(app.ownRequests[0].output_config).toEqual({ effort: SETTINGS.effort });
    expect(res.events[0].data.effort).toBeUndefined();
  });

  it("sends the server's AI_EFFORT to Isoquant on its own levels", async () => {
    const fake = fakeTransport(() => ({ body: textCompletion("Iso.") }));
    app = await startApp({ http: fake.transport, serverSettings: { provider: "isoquant", model: "glm-5.3-flash", effort: "medium" } });
    const { c } = await signedIn(app);
    await chat(app, c);
    expect(fake.requests[0].json).toMatchObject({ reasoning_effort: "high", max_tokens: SETTINGS.freeMaxTokens });
  });
});

/** A user row on an old schema: the users repo targets the newest columns, so these tests insert by hand. */
function legacyUser(db: DatabaseSync, email: string, displayName: string): string {
  const id = randomUUID();
  db.prepare("INSERT INTO users (id, email, password_hash, display_name, created_at) VALUES (?, ?, 'x', ?, 1)").run(id, email, displayName);
  return id;
}

describe("migration 045", () => {
  it("adds an effort column (NULL = provider default) to saved keys, which stay readable", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const all = loadMigrations();
    migrate(db, all.filter((m) => m.version < 45));
    const user = { id: legacyUser(db, "a@example.com", "A") };
    const box = createSecretBox(SECRET)!;
    db.prepare("INSERT INTO ai_byok_keys (user_id, provider, model, label, key_enc, key_last4, active, created_at) VALUES (?, 'openrouter', 'acme/m1', 'OpenRouter', ?, 'abcd', 1, 1)").run(
      user.id,
      box.seal(OR_KEY, `${user.id}|openrouter|byok`),
    );
    expect(migrate(db, all)).toEqual(all.filter((m) => m.version >= 45).map((m) => m.version));
    const repo = byokRepo(db, box);
    expect(repo.load(user.id)).toMatchObject({ provider: "openrouter", model: "acme/m1", effort: null, key: OR_KEY });
    repo.setChoice(user.id, "openrouter", { effort: "high" });
    expect(db.prepare("SELECT effort FROM ai_byok_keys WHERE user_id = ?").get(user.id)).toEqual({ effort: "high" });
    db.close();
  });
});

describe("migration 044", () => {
  it("moves existing Anthropic keys (and always-use) into the provider table, still readable", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const all = loadMigrations();
    migrate(db, all.filter((m) => m.version < 44));
    const a = { id: legacyUser(db, "a@example.com", "A") };
    const b = { id: legacyUser(db, "b@example.com", "B") };
    const box = createSecretBox(SECRET)!;
    const insert = db.prepare("INSERT INTO ai_byok (user_id, key_enc, key_last4, always_use, created_at, last_used_at, last_error, last_error_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run(a.id, box.seal(USER_KEY, `${a.id}|anthropic|byok`), "WXyz", 1, 1000, 2000, null, null);
    insert.run(b.id, box.seal(USER_KEY, `${b.id}|anthropic|byok`), "WXyz", 0, 1500, null, "old error", 1600);

    expect(migrate(db, all)).toEqual(all.filter((m) => m.version >= 44).map((m) => m.version));
    const rows = db.prepare("SELECT user_id, provider, base_url, model, label, key_last4, active, created_at, last_used_at, last_error FROM ai_byok_keys ORDER BY created_at").all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { user_id: a.id, provider: "anthropic", base_url: null, model: null, label: "Anthropic", key_last4: "WXyz", active: 1, created_at: 1000, last_used_at: 2000, last_error: null },
      { user_id: b.id, provider: "anthropic", base_url: null, model: null, label: "Anthropic", key_last4: "WXyz", active: 1, created_at: 1500, last_used_at: null, last_error: "old error" },
    ]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ai_byok'").get()).toBeUndefined();
    const repo = byokRepo(db, box);
    expect(repo.load(a.id)).toMatchObject({ provider: "anthropic", key: USER_KEY, alwaysUse: true });
    expect(repo.load(b.id)).toMatchObject({ key: USER_KEY, alwaysUse: false });
    db.close();
  });
});

describe("server key on an OpenAI-compatible provider (Novita GLM-5.3)", () => {
  let app: App;
  afterEach(() => app?.close());
  const NOVITA = { provider: "novita", model: "zai-org/glm-5.3" } as const;

  it("reads AI_PROVIDER, AI_API_KEY and the per-provider default model from the environment", () => {
    expect(aiSettingsFromEnv({ AI_PROVIDER: "novita", AI_API_KEY: "nv-key" })).toMatchObject({ provider: "novita", apiKey: "nv-key", model: "zai-org/glm-5.3" });
    expect(aiSettingsFromEnv({ ANTHROPIC_API_KEY: "sk-ant-x" })).toMatchObject({ provider: "anthropic", apiKey: "sk-ant-x", model: "claude-opus-5-5" });
    // ANTHROPIC_API_KEY is never sent to another provider.
    expect(aiSettingsFromEnv({ AI_PROVIDER: "novita", ANTHROPIC_API_KEY: "sk-ant-x" }).apiKey).toBeUndefined();
    expect(aiSettingsFromEnv({ AI_PROVIDER: "openrouter", AI_API_KEY: "k" }).model).toBe("");
    expect(aiSettingsFromEnv({ AI_PROVIDER: "novita", AI_API_KEY: "k", AI_MODEL: "zai-org/glm-5.3-flash" }).model).toBe("zai-org/glm-5.3-flash");
  });

  it("answers the free request on Novita with the server key and never names the model", async () => {
    const fake = fakeTransport(() => ({ body: textCompletion("GLM answer.", { usage: { prompt_tokens: 50, completion_tokens: 10 } }) }));
    app = await startApp({ http: fake.transport, serverSettings: NOVITA });
    const { c, user } = await signedIn(app);
    expect((await c.get("/api/ai/status")).body.enabled).toBe(true);
    const res = await chat(app, c);
    expect(res.events[0].data).toEqual({ free: expect.any(Object), using: "free" });
    expect(res.events.at(-1)!.event).toBe("done");
    expect(res.events.filter((e) => e.event === "text").map((e) => e.data.delta).join("")).toBe("GLM answer.");
    expect(res.text).not.toContain("glm-5.3");
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0].url).toBe("https://api.novita.ai/openai/chat/completions");
    expect(fake.requests[0].headers.authorization).toBe("Bearer server-key");
    expect(fake.requests[0].json?.model).toBe("zai-org/glm-5.3");
    expect(freeUsed(app, user.id)).toBe(1);
  });

  it("gives the free request back and reports a misconfigured server key on a 401", async () => {
    const fake = fakeTransport(() => ({ status: 401, body: JSON.stringify({ error: { message: "bad key server-key" } }) }));
    app = await startApp({ http: fake.transport, serverSettings: NOVITA });
    const { c, user } = await signedIn(app);
    const res = await chat(app, c);
    const last = res.events.at(-1)!;
    expect(last.event).toBe("error");
    expect(last.data.code).toBe("ai_misconfigured");
    expect(res.text).not.toContain("server-key");
    expect(freeUsed(app, user.id)).toBe(0);
  });

  it("stays off, with a clear status, when the provider needs a model that isn't set", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    app = await startApp({ serverSettings: { provider: "openrouter", model: "" } });
    const { c } = await signedIn(app);
    expect((await c.get("/api/ai/status")).body.enabled).toBe(false);
    expect((await chat(app, c)).body.code).toBe("ai_disabled");
    expect(warn.mock.calls.flat().join(" ")).toContain("set AI_MODEL");
    warn.mockRestore();
  });
});


describe("Connect OpenRouter (OAuth with PKCE)", () => {
  let app: App;
  afterEach(() => app.close());
  const CONNECTED_KEY = "sk-or-v1-connected0123456789abcdef";

  /** Starts a connect as `c`. `jar` is what that browser sends back on the redirect: its session plus the state cookie. */
  async function begin(c: TestClient) {
    // Raw fetch: the test client's one-cookie jar would let the state cookie replace the session cookie.
    const raw = await fetch(`${app.base}/api/ai/openrouter/connect`, { method: "POST", headers: { cookie: c.cookie } });
    const body = (await raw.json()) as { url: string };
    const res = { status: raw.status, headers: raw.headers, body };
    const stateCookie = (raw.headers.get("set-cookie") ?? "").split(";")[0];
    const url = new URL(body.url);
    const callback = new URL(url.searchParams.get("callback_url")!);
    return {
      res, url, callback, state: callback.searchParams.get("state")!, challenge: url.searchParams.get("code_challenge")!,
      stateCookie, setCookie: raw.headers.get("set-cookie") ?? "", jar: `${c.cookie}; ${stateCookie}`,
    };
  }
  const callback = (state: string | null, code: string | null, cookie = "") =>
    fetch(`${app.base}/api/ai/openrouter/callback?${new URLSearchParams({ ...(state ? { state } : {}), ...(code ? { code } : {}) })}`, { redirect: "manual", headers: cookie ? { cookie } : {} });

  it("needs sign-in and a key store on the server", async () => {
    app = await startApp();
    expect((await new TestClient(app.base).post("/api/ai/openrouter/connect")).status).toBe(401);
    await app.close();
    app = await startApp({ secret: undefined });
    const { c } = await signedIn(app);
    expect((await c.post("/api/ai/openrouter/connect")).status).toBe(503);
  });

  it("sends the user to OpenRouter with an S256 challenge and a callback on our API", async () => {
    app = await startApp();
    const { c } = await signedIn(app);
    const { res, url, callback: cb, state, challenge, setCookie } = await begin(c);
    expect(res.status).toBe(200);
    // The state also goes into a short-lived cookie that only this browser sends back (HttpOnly, SameSite Lax, scoped to the callback).
    expect(setCookie).toMatch(/^tv_oc=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\/api\/ai\/openrouter/);
    expect(setCookie).toMatch(/Max-Age=600/i);
    expect(`${url.origin}${url.pathname}`).toBe("https://openrouter.ai/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(`${cb.origin}${cb.pathname}`).toBe("http://localhost:0/api/ai/openrouter/callback");
    expect(state.length).toBeGreaterThanOrEqual(32);
    // Each start is new: a different state and challenge.
    const second = await begin(c);
    expect(second.state).not.toBe(state);
    expect(second.challenge).not.toBe(challenge);
  });

  it("trades the code and the verifier for a key, saves it like any key, and sends the user home", async () => {
    const fake = fakeTransport(() => ({ body: JSON.stringify({ key: CONNECTED_KEY }) }));
    app = await startApp({ http: fake.transport });
    const { c, user } = await signedIn(app);
    const { state, challenge, jar } = await begin(c);
    const res = await callback(state, "one-time-code", jar);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://localhost:3000/?ai=connected");
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0].url).toBe("https://openrouter.ai/api/v1/auth/keys");
    expect(fake.requests[0].json).toMatchObject({ code: "one-time-code", code_challenge_method: "S256" });
    // The verifier that went to OpenRouter is the one the challenge was made from.
    expect(createHash("sha256").update(String(fake.requests[0].json!.code_verifier)).digest("base64url")).toBe(challenge);
    const saved = (await c.get("/api/ai/byok")).body;
    expect(saved).toMatchObject({ present: true, provider: "openrouter", model: "openrouter/auto" });
    expect(saved.saved[0]).toMatchObject({ provider: "openrouter", label: "OpenRouter (connected)", last4: CONNECTED_KEY.slice(-4) });
    expect(JSON.stringify(saved)).not.toContain(CONNECTED_KEY);
    // Stored encrypted, readable by the same path as a pasted key.
    expect(app.ctx.db.prepare("SELECT key_enc FROM ai_byok_keys WHERE user_id = ?").get(user.id)?.key_enc).not.toContain(CONNECTED_KEY);
    expect(byokRepo(app.ctx.db, createSecretBox(SECRET)).load(user.id)?.key).toBe(CONNECTED_KEY);
  });

  it("refuses an unknown, reused or missing state without calling OpenRouter or saving anything", async () => {
    const fake = fakeTransport(() => ({ body: JSON.stringify({ key: CONNECTED_KEY }) }));
    app = await startApp({ http: fake.transport });
    const { c } = await signedIn(app);
    expect((await callback("made-up-state", "code")).headers.get("location")).toBe("http://localhost:3000/?ai=connect_failed");
    expect((await callback(null, "code")).headers.get("location")).toBe("http://localhost:3000/?ai=connect_failed");
    const { state, jar } = await begin(c);
    expect((await callback(state, null, jar)).headers.get("location")).toBe("http://localhost:3000/?ai=connect_failed");
    // A state works once: the failed try above used it up.
    expect((await callback(state, "code", jar)).headers.get("location")).toBe("http://localhost:3000/?ai=connect_failed");
    expect(fake.requests).toHaveLength(0);
    expect((await c.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("saves nothing when OpenRouter refuses the code or answers without a usable key", async () => {
    let reply: { status?: number; body: string } = { status: 400, body: JSON.stringify({ error: { message: "invalid code" } }) };
    const fake = fakeTransport(() => reply);
    app = await startApp({ http: fake.transport });
    const { c } = await signedIn(app);
    for (const next of [reply, { body: JSON.stringify({}) }, { body: "not json" }, { body: JSON.stringify({ key: "has spaces in it" }) }]) {
      reply = next;
      const { state, jar } = await begin(c);
      expect((await callback(state, "code", jar)).headers.get("location")).toBe("http://localhost:3000/?ai=connect_failed");
    }
    expect(fake.requests).toHaveLength(4);
    expect((await c.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("refuses a callback from another account, from no session, or without the state cookie, and saves nothing", async () => {
    const fake = fakeTransport(() => ({ body: JSON.stringify({ key: CONNECTED_KEY }) }));
    app = await startApp({ http: fake.transport });
    const attacker = await signedIn(app);
    const victim = new TestClient(app.base);
    await victim.register("victim@example.com");
    const failed = "http://localhost:3000/?ai=connect_failed";
    // The attacker starts a connect and sends the genuine OpenRouter link to the victim. The victim approves, and the
    // browser comes back with the victim's session. The state cookie was set in the attacker's browser, not the victim's.
    for (const [who, cookie] of [
      ["victim session, no state cookie", victim.cookie],
      ["no session at all", ""],
    ] as const) {
      const { state } = await begin(attacker.c);
      expect((await callback(state, "code", cookie)).headers.get("location"), who).toBe(failed);
    }
    // Even a victim browser that somehow holds the attacker's state cookie is refused: it is a different account.
    const started = await begin(attacker.c);
    expect((await callback(started.state, "code", `${victim.cookie}; ${started.stateCookie}`)).headers.get("location")).toBe(failed);
    // The state is burned by the failed tries, so the attacker cannot finish it afterwards either.
    expect((await callback(started.state, "code", started.jar)).headers.get("location")).toBe(failed);
    expect(fake.requests).toHaveLength(0);
    expect((await attacker.c.get("/api/ai/byok")).body.present).toBe(false);
    expect((await victim.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("refuses the right session when the state cookie is missing or belongs to another connect", async () => {
    const fake = fakeTransport(() => ({ body: JSON.stringify({ key: CONNECTED_KEY }) }));
    app = await startApp({ http: fake.transport });
    const { c } = await signedIn(app);
    const failed = "http://localhost:3000/?ai=connect_failed";
    const first = await begin(c);
    expect((await callback(first.state, "code", c.cookie)).headers.get("location")).toBe(failed);
    const a = await begin(c);
    const b = await begin(c);
    expect((await callback(a.state, "code", `${c.cookie}; ${b.stateCookie}`)).headers.get("location")).toBe(failed);
    expect(fake.requests).toHaveLength(0);
    expect((await c.get("/api/ai/byok")).body.present).toBe(false);
  });

  it("completes only for the account and browser that started the connect", async () => {
    const fake = fakeTransport(() => ({ body: JSON.stringify({ key: CONNECTED_KEY }) }));
    app = await startApp({ http: fake.transport });
    const a = await signedIn(app);
    const other = new TestClient(app.base);
    await other.register("other@example.com");
    const { state, jar } = await begin(a.c);
    expect((await callback(state, "code", jar)).headers.get("location")).toBe("http://localhost:3000/?ai=connected");
    expect((await a.c.get("/api/ai/byok")).body.present).toBe(true);
    expect((await other.get("/api/ai/byok")).body.present).toBe(false);
  });
});

describe("connectStore", () => {
  it("expires a pending connect after ten minutes and allows one use", async () => {
    const { connectStore, pkceChallenge } = await import("./openrouterConnect.js");
    let now = 1_000;
    const store = connectStore(() => now);
    const first = store.start("u1");
    const taken = store.take(first.state)!;
    expect(pkceChallenge(taken.verifier)).toBe(first.challenge);
    const a = store.start("u1");
    now += 10 * 60_000 + 1;
    expect(store.take(a.state)).toBeNull();
    const b = store.start("u2");
    expect(store.take(b.state)).toMatchObject({ userId: "u2" });
    expect(store.take(b.state)).toBeNull();
  });
});
