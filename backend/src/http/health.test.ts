import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { blockDhanOwnerFeed, unblockDhanOwnerFeed } from "../config.js";
import { startTestApp } from "../test/harness.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp();
});
afterAll(() => app.close());
afterEach(() => {
  vi.unstubAllEnvs();
  unblockDhanOwnerFeed();
});

const raw = (path: string, init: RequestInit = {}) => fetch(app.base + path, init);
const stubDhan = (clientId: string, pin: string, totp: string) => {
  vi.stubEnv("DHAN_CLIENT_ID", clientId);
  vi.stubEnv("DHAN_PIN", pin);
  vi.stubEnv("DHAN_TOTP_SECRET", totp);
};

describe("GET /api/health/feeds", () => {
  it("reports a healthy database and the feed states", async () => {
    stubDhan("", "", "");
    const res = await raw("/api/health/feeds");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.db).toBe("ok");
    expect(["ok", "degraded"]).toContain(body.status);
    expect(typeof body.uptime).toBe("number");
    expect(typeof body.binance.ok).toBe("boolean");
    expect(body.alerts.streams).toBe(0);
    expect(body.dhan).toEqual({ lock: "off", tokenExpiresInMs: null, loginAgeMs: null, error: false });
  });

  it("keeps /api/health cheap and unchanged", async () => {
    const body = await (await raw("/api/health")).json();
    expect(Object.keys(body).sort()).toEqual(["db", "ok", "uptime"]);
  });

  it("says the lock is held, without exposing any Dhan login value", async () => {
    stubDhan("client-id-7771", "pin-8882", "TOTPSECRET9993");
    const text = await (await raw("/api/health/feeds")).text();
    expect(JSON.parse(text).dhan.lock).toBe("held");
    for (const v of ["client-id-7771", "pin-8882", "TOTPSECRET9993"]) expect(text).not.toContain(v);
  });

  it("says blocked, without the pid or lock path", async () => {
    stubDhan("client-id-7771", "pin-8882", "TOTPSECRET9993");
    blockDhanOwnerFeed("pid 4242424 /secret-lock-dir/dhan.lock");
    const res = await raw("/api/health/feeds");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).dhan.lock).toBe("blocked");
    expect(text).not.toContain("4242424");
    expect(text).not.toContain("secret-lock-dir");
  });

  it("answers 503 when the database is down", async () => {
    const app2 = await startTestApp();
    try {
      app2.ctx.db.close();
      const res = await fetch(`${app2.base}/api/health/feeds`);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({ ok: false, status: "down", db: "error" });
    } finally {
      try {
        await app2.close();
      } catch {
        // The database was already closed.
      }
    }
  });
});
