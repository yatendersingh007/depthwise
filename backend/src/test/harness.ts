import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { vi } from "vitest";
import { alertService, type AlertServiceOptions } from "../alerts/service.js";
import { createApp } from "../app.js";
import type { AppContext } from "../context.js";
import { openDatabase } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { createMailer, memoryTransport } from "../mail/index.js";

/** Marks the account's email as confirmed (what clicking the confirmation link does). */
export const verifyEmail = (ctx: AppContext, email = "trader@example.com") => ctx.repos.users.markEmailVerified(ctx.repos.users.findByEmail(email)!.id);

export const TEST_ORIGIN = "http://localhost:3000";

/** A fresh in-memory app listening on a random port. */
export async function startTestApp(overrides: Partial<AppContext["auth"]> = {}, alerts?: AlertServiceOptions, extra: Partial<AppContext> = {}) {
  const db = openDatabase(":memory:");
  // Account mail (reset / confirmation links) lands here instead of the console.
  const outbox = memoryTransport();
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
      ...overrides,
    },
    frontendOrigins: [TEST_ORIGIN],
    publicApiUrl: "http://localhost:0",
    devBilling: true,
    mail: createMailer(outbox, "Depthbeam <test@localhost>"),
    ...extra,
  };
  // Tests never ask Binance whether a symbol exists: every symbol is listed unless a test says otherwise.
  alertService(ctx, { knownSymbol: async () => true, ...alerts });
  const server: Server = createServer(createApp(ctx));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    ctx,
    base,
    /** Every account email sent so far. */
    outbox: outbox.sent,
    client: () => new TestClient(base),
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

/** fetch wrapper with a one-cookie jar for the session cookie. */
export class TestClient {
  cookie = "";
  constructor(private base: string) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) {
      const [pair] = set.split(";");
      this.cookie = pair.endsWith("=") ? "" : pair;
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body?: unknown) => this.request("POST", path, body);
  put = (path: string, body?: unknown) => this.request("PUT", path, body);
  del = (path: string) => this.request("DELETE", path);

  register(email = "trader@example.com", password = "correct horse battery") {
    return this.post("/api/auth/register", { email, password, displayName: "Trader", acceptedTerms: true });
  }
}

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

/** What one fake Google endpoint does: answer with a status and JSON body, or hang until the caller's signal aborts. */
export type FakeGoogleReply = { status?: number; body?: unknown } | "stall";

export interface FakeGoogleCall {
  url: string;
  init?: RequestInit;
}

/**
 * Stubs global fetch with a fake Google token and userinfo endpoint. Requests to `passThrough`
 * (the test server) reach the real fetch; any other URL throws like an unreachable host.
 * Edit `token` and `userinfo` between calls. Undo with `vi.unstubAllGlobals()`.
 */
export function stubFakeGoogle(passThrough: string) {
  const real = globalThis.fetch;
  const fake = {
    token: { body: { access_token: "fake-access-token" } } as FakeGoogleReply,
    userinfo: { body: { sub: "g-1", email: "google.user@example.com", email_verified: true, name: "Google User" } } as FakeGoogleReply,
    /** Every call that reached the fake Google (not the test server), in order. */
    calls: [] as FakeGoogleCall[],
    callsTo: (url: string) => fake.calls.filter((c) => c.url === url),
  };
  const answer = (reply: FakeGoogleReply, signal?: AbortSignal | null): Promise<Response> => {
    if (reply !== "stall") return Promise.resolve(Response.json(reply.body ?? {}, { status: reply.status ?? 200 }));
    return new Promise<Response>((_resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(passThrough)) return real(input, init);
    if (url !== GOOGLE_TOKEN_URL && url !== GOOGLE_USERINFO_URL) throw new TypeError(`fetch failed: unexpected ${url}`);
    fake.calls.push({ url, init });
    return answer(url === GOOGLE_TOKEN_URL ? fake.token : fake.userinfo, init?.signal);
  });
  return fake;
}

/**
 * Links `chatId` to the user through the real flow: a link code is created and "/start CODE" is
 * delivered as the bot's update would be. Free-form chat ids are refused by the API (security S2).
 */
export async function linkTelegramChat(ctx: AppContext, userId: string, chatId: number) {
  const { telegram } = alertService(ctx);
  const made = telegram.links.create(userId);
  if (!("code" in made)) throw new Error("link code rate limited");
  const outcome = await telegram.handleUpdate({ update_id: 1, message: { text: `/start ${made.code}`, chat: { id: chatId, type: "private" } } });
  if (outcome.status !== "linked") throw new Error(`Telegram link failed: ${outcome.status}`);
}
