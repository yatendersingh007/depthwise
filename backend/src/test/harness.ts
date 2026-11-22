import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { alertService, type AlertServiceOptions } from "../alerts/service.js";
import { createApp } from "../app.js";
import type { AppContext } from "../context.js";
import { openDatabase } from "../db/index.js";
import { createRepos } from "../db/repos/index.js";
import { createMailer, memoryTransport } from "../mail/index.js";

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
    mail: createMailer(outbox, "Depthwise <test@localhost>"),
    ...extra,
  };
  if (alerts) alertService(ctx, alerts);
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
    return this.post("/api/auth/register", { email, password, displayName: "Trader" });
  }
}
