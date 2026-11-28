import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_HTTP_SETTINGS } from "../context.js";
import { startTestApp, TEST_ORIGIN } from "../test/harness.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp();
});
afterAll(() => app.close());
afterEach(() => vi.unstubAllEnvs());

const raw = (path: string, init: RequestInit = {}) => fetch(app.base + path, init);

describe("HTTP hardening", () => {
  it("sends security headers and no fingerprint", async () => {
    const res = await raw("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("x-powered-by")).toBeNull();
    // HSTS is production-only (DEFAULT_HTTP_SETTINGS in tests).
    expect(res.headers.get("strict-transport-security")).toBeNull();
  });

  it("tags responses with a request id, reusing a sane incoming one", async () => {
    const generated = await raw("/api/health");
    expect(generated.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const reused = await raw("/api/health", { headers: { "x-request-id": "edge-123" } });
    expect(reused.headers.get("x-request-id")).toBe("edge-123");
    const replaced = await raw("/api/health", { headers: { "x-request-id": "bad id\twith spaces" } });
    expect(replaced.headers.get("x-request-id")).not.toContain(" ");
  });

  it("returns JSON 404s for unknown routes", async () => {
    const res = await raw("/api/does-not-exist");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Not found");
    expect(body.requestId).toBe(res.headers.get("x-request-id"));
  });

  it("rejects bodies above the global cap before parsing, with CORS headers", async () => {
    const res = await raw("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: TEST_ORIGIN },
      body: JSON.stringify({ email: "x".repeat(600 * 1024), password: "x" }),
    });
    expect(res.status).toBe(413);
    expect(res.headers.get("access-control-allow-origin")).toBe(TEST_ORIGIN);
  });

  it("rejects very long URLs", async () => {
    const res = await raw(`/api/klines?symbol=${"A".repeat(9000)}`);
    expect(res.status).toBe(414);
  });

  it("answers malformed JSON with a clean 400", async () => {
    const res = await raw("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: TEST_ORIGIN },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Invalid JSON body");
    expect(typeof body.requestId).toBe("string");
  });

  it("limits the state, alerts, screener and brokers routes per IP, not health", async () => {
    // No Dhan login in this test, so the status route stays offline.
    for (const k of ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET"]) vi.stubEnv(k, "");
    const limited = await startTestApp({}, undefined, { http: { ...DEFAULT_HTTP_SETTINGS, backstopLimit: { windowMs: 60_000, max: 3 } } });
    try {
      for (let i = 0; i < 3; i++) expect((await fetch(`${limited.base}/api/brokers/dhan/status`)).status).toBe(200);
      const res = await fetch(`${limited.base}/api/brokers/dhan/status`);
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBeTruthy();
      expect((await res.json()).error).toBe("Too many requests. Slow down and try again shortly.");
      // One shared budget: another guarded route is refused too, while health and billing stay open.
      expect((await fetch(`${limited.base}/api/state`)).status).toBe(429);
      expect((await fetch(`${limited.base}/api/health`)).status).toBe(200);
      expect((await fetch(`${limited.base}/api/health/feeds`)).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
      await limited.close();
    }
  });
});
