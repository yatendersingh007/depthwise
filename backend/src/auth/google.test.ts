import { afterEach, describe, expect, it, vi } from "vitest";
import { startTestApp, TEST_ORIGIN } from "../test/harness.js";

describe("Google sign-in callback", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("bounds both Google calls with a timeout signal and still signs the user in", async () => {
    const app = await startTestApp({}, undefined, { google: { clientId: "id", clientSecret: "sec" } });
    try {
      const real = globalThis.fetch;
      const signals = new Map<string, AbortSignal | null | undefined>();
      vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith(app.base)) return real(input, init);
        signals.set(url, init?.signal);
        if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "t" });
        if (url === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json({ sub: "g1", email: "a@b.com", email_verified: true });
        throw new Error(`unexpected fetch ${url}`);
      });
      const res = await fetch(`${app.base}/api/auth/google/callback?code=c&state=s`, { redirect: "manual", headers: { cookie: "tv_oauth_state=s" } });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth=google`);
      expect(signals.get("https://oauth2.googleapis.com/token")).toBeInstanceOf(AbortSignal);
      expect(signals.get("https://openidconnect.googleapis.com/v1/userinfo")).toBeInstanceOf(AbortSignal);
    } finally {
      await app.close();
    }
  });
});
