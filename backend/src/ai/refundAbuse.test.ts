import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { authRouter } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { openDatabase } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { createMailer, memoryTransport } from "../mail/index.js";
import { fakeMarket } from "../test/aiFakes.js";
import { TestClient, verifyEmail } from "../test/harness.js";
import type { ChatClient, ChatStream } from "./chat.js";
import { aiRouter } from "./routes.js";
import type { AiSettings } from "./settings.js";

const SETTINGS: AiSettings = { apiKey: "test", model: "claude-opus-5-5", effort: "medium", maxTurns: 4, maxTokens: 64_000, perMinute: 100, freeMaxTokens: 8000, freeMonthlyCap: 1000 };
const BODY = { messages: [{ role: "user", content: "Explain this move" }], context: { symbol: "BTCUSDT", interval: "1h" } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A model that behaves like a slow provider: `turns` are played in order and each either finishes
 * with a tool call, fails, or thinks (no text) until the request is aborted.
 */
type Turn = "tool" | "think" | "fail";
function slowModel(turns: Turn[]) {
  let i = 0;
  let started!: () => void;
  const firstThinking = new Promise<void>((r) => (started = r));
  const client: ChatClient = {
    beta: {
      messages: {
        stream(_body, options): ChatStream {
          const turn = turns[i++];
          if (turn === "fail") throw new Error("provider exploded");
          if (turn === "tool") {
            const message = {
              id: "m", type: "message", role: "assistant", model: "x", stop_reason: "tool_use",
              content: [{ type: "tool_use", id: "t1", name: "get_funding_oi", input: { symbol: "BTCUSDT" } }],
              usage: { input_tokens: 100, output_tokens: 20 },
            };
            return { async *[Symbol.asyncIterator]() {}, finalMessage: async () => message } as unknown as ChatStream;
          }
          const hang = (async () => {
            started();
            await new Promise<void>((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
          })();
          return {
            async *[Symbol.asyncIterator]() {
              await hang;
            },
            finalMessage: () => hang as never,
          } as unknown as ChatStream;
        },
      },
    },
  };
  return { client, firstThinking };
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => close?.());

async function start(client: ChatClient, settings: AiSettings = SETTINGS) {
  const db = openDatabase(":memory:");
  const ctx: AppContext = {
    db,
    repos: createRepos(db),
    auth: { jwtSecret: "test-secret-test-secret-test-secret", sessionTtlMs: 3600_000, cookieSecure: false, bcryptRounds: 4, loginLimit: { windowMs: 60_000, max: 100 }, registerLimit: { windowMs: 60_000, max: 100 } },
    frontendOrigins: ["http://localhost:3000"],
    publicApiUrl: "http://localhost:0",
    devBilling: false,
    mail: createMailer(memoryTransport(), "Depthbeam <test@localhost>"),
  };
  const app = express();
  app.use("/api/auth", authRouter(ctx));
  app.use("/api/ai", aiRouter(ctx, { settings, client, market: fakeMarket() }));
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise<void>((resolve) => server.close(() => (db.close(), resolve())));
  const c = new TestClient(base);
  await c.register();
  verifyEmail(ctx, "trader@example.com");
  const used = () => Number((db.prepare("SELECT COALESCE(SUM(requests), 0) AS n FROM ai_usage").get() as { n: number }).n);
  return { base, c, used };
}

async function chatAndAbort(app: Awaited<ReturnType<typeof start>>, firstThinking: Promise<void>) {
  const ctl = new AbortController();
  const res = await fetch(`${app.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: app.c.cookie }, body: JSON.stringify(BODY), signal: ctl.signal });
  await firstThinking;
  ctl.abort();
  await res.body?.cancel().catch(() => undefined);
  await sleep(100);
}

describe("the free AI request and aborted requests", () => {
  it("keeps the free request when the client disconnects while the model is still thinking", async () => {
    const model = slowModel(["think"]);
    const app = await start(model.client);
    await chatAndAbort(app, model.firstThinking);
    expect(app.used()).toBe(1);
  });

  it("keeps the free request when the client disconnects after a tool round already ran", async () => {
    const model = slowModel(["tool", "think"]);
    const app = await start(model.client);
    await chatAndAbort(app, model.firstThinking);
    expect(app.used()).toBe(1);
  });

  it("keeps the free request when the provider fails after a tool round already ran", async () => {
    const app = await start(slowModel(["tool", "fail"]).client);
    const res = await fetch(`${app.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: app.c.cookie }, body: JSON.stringify(BODY) });
    await res.text();
    expect(app.used()).toBe(1);
  });

  it("still gives the free request back when the provider fails before any work was done", async () => {
    const app = await start(slowModel(["fail"]).client);
    const res = await fetch(`${app.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: app.c.cookie }, body: JSON.stringify(BODY) });
    await res.text();
    expect(app.used()).toBe(0);
  });

  // Security validation lead 16: aborting before the first text is no way around the per minute limit or the free request.
  it("keeps the free request after an abort (no second try) and still answers 429 beyond the per minute limit", async () => {
    const model = slowModel(["think", "think", "think"]);
    const app = await start(model.client, { ...SETTINGS, perMinute: 2 });
    const post = async (abortAfterMs: number) => {
      const ctl = new AbortController();
      const res = await fetch(`${app.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie: app.c.cookie }, body: JSON.stringify(BODY), signal: ctl.signal });
      if (res.status !== 200) return res.status;
      await sleep(abortAfterMs);
      ctl.abort();
      await res.body?.cancel().catch(() => undefined);
      await sleep(80);
      return 200;
    };
    expect(await post(50)).toBe(200);
    // The aborted request used the model, so the account's one free request is gone: no second try.
    expect(await post(50)).toBe(402);
    expect(await post(50)).toBe(429);
    expect(app.used()).toBe(1);
  });
});
