import { afterEach, describe, expect, it, vi } from "vitest";
import { GOOGLE_TOKEN_URL, GOOGLE_USERINFO_URL, startTestApp, stubFakeGoogle, TEST_ORIGIN } from "../test/harness.js";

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
      const res = await fetch(`${app.base}/api/auth/google/callback?code=c&state=s`, { redirect: "manual", headers: { cookie: "tv_oauth_state=s; tv_oauth_terms=1" } });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth=google`);
      expect(signals.get("https://oauth2.googleapis.com/token")).toBeInstanceOf(AbortSignal);
      expect(signals.get("https://openidconnect.googleapis.com/v1/userinfo")).toBeInstanceOf(AbortSignal);
    } finally {
      await app.close();
    }
  });
});

const STATE_COOKIE = "tv_oauth_state";
const GOOGLE = { clientId: "client-id-1", clientSecret: "client-secret-1" };

async function googleApp() {
  const app = await startTestApp({}, undefined, { google: GOOGLE });
  const fake = stubFakeGoogle(app.base);
  const get = (path: string, cookie?: string) =>
    fetch(`${app.base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
  /** Starts the flow and returns the state Google would echo back, plus the cookie pair a browser would send. */
  const start = async (acceptedTerms = true) => {
    const res = await get(`/api/auth/google${acceptedTerms ? "?accepted_terms=1" : ""}`);
    const state = new URL(res.headers.get("location")!).searchParams.get("state")!;
    const terms = res.headers.getSetCookie().find((c) => c.startsWith("tv_oauth_terms="))?.split(";")[0];
    return { res, state, cookie: `${STATE_COOKIE}=${state}${terms ? `; ${terms}` : ""}` };
  };
  const sessionCookie = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith("tv_session="));
  const countUsers = () => (app.ctx.db.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n;
  return { app, fake, get, start, sessionCookie, countUsers };
}

describe("Google sign-in router", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("start sets the state cookie and redirects to Google with the client id, redirect uri and that state", async () => {
    const { app, fake, start } = await googleApp();
    try {
      const { res, state } = await start();
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(location.searchParams.get("client_id")).toBe(GOOGLE.clientId);
      expect(location.searchParams.get("redirect_uri")).toBe(`${app.ctx.publicApiUrl}/api/auth/google/callback`);
      expect(location.searchParams.get("response_type")).toBe("code");
      expect(location.searchParams.get("scope")).toBe("openid email profile");
      expect(state.length).toBeGreaterThanOrEqual(32);
      const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE_COOKIE}=`))!;
      expect(cookie).toContain(`${STATE_COOKIE}=${state}`);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toContain("Path=/api/auth/google");
      expect(cookie).toContain("Max-Age=600");
      // The secret never travels to the browser, and starting calls no Google API.
      expect(location.href).not.toContain(GOOGLE.clientSecret);
      expect(fake.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("each start issues a fresh state", async () => {
    const { app, start } = await googleApp();
    try {
      const a = await start();
      const b = await start();
      expect(a.state).not.toBe(b.state);
    } finally {
      await app.close();
    }
  });

  it("is only mounted when Google credentials are configured", async () => {
    const app = await startTestApp();
    try {
      expect((await fetch(`${app.base}/api/auth/google`, { redirect: "manual" })).status).toBe(404);
      expect((await app.client().get("/api/auth/providers")).body.google).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("is advertised in the providers list when configured", async () => {
    const { app } = await googleApp();
    try {
      expect((await app.client().get("/api/auth/providers")).body.google).toBe(true);
    } finally {
      await app.close();
    }
  });

  describe("state check (CSRF)", () => {
    it("a state that differs from the cookie goes to the error page without calling Google or signing in", async () => {
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        const { cookie } = await start();
        const res = await get("/api/auth/google/callback?code=c&state=forged-state", cookie);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth_error=google_state`);
        expect(fake.calls).toHaveLength(0);
        expect(sessionCookie(res)).toBeUndefined();
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("a missing state cookie is refused the same way", async () => {
      const { app, fake, get, start, countUsers } = await googleApp();
      try {
        const { state } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`);
        expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth_error=google_state`);
        expect(fake.calls).toHaveLength(0);
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("a missing code or missing state query is refused without calling Google", async () => {
      const { app, fake, get, start } = await googleApp();
      try {
        const { state, cookie } = await start();
        for (const path of [`/api/auth/google/callback?state=${state}`, "/api/auth/google/callback?code=c", "/api/auth/google/callback"]) {
          const res = await get(path, cookie);
          expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth_error=google_state`);
        }
        expect(fake.calls).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it("a matching state clears the state cookie on the way out", async () => {
      const { app, get, start } = await googleApp();
      try {
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE_COOKIE}=`))!;
        expect(cleared).toMatch(/^tv_oauth_state=;/);
        expect(cleared).toContain("Path=/api/auth/google");
      } finally {
        await app.close();
      }
    });
  });

  describe("Google failures redirect to google_failed", () => {
    const failed = `${TEST_ORIGIN}/?auth_error=google_failed`;

    it("a non-200 token response", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        fake.token = { status: 400, body: { error: "invalid_grant" } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=bad&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(sessionCookie(res)).toBeUndefined();
        expect(fake.callsTo(GOOGLE_USERINFO_URL)).toHaveLength(0);
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("a token response without an access token", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, countUsers } = await googleApp();
      try {
        fake.token = { body: { token_type: "Bearer" } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("a non-200 userinfo response", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        fake.userinfo = { status: 401, body: { error: "invalid_token" } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(sessionCookie(res)).toBeUndefined();
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("userinfo without a usable email", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, countUsers } = await googleApp();
      try {
        fake.userinfo = { body: { sub: "g-1", email: "not-an-email", email_verified: true } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    // AbortSignal.timeout runs on Node's internal timer, which fake timers cannot advance, so the
    // 8 second budget is asserted through a spy and the signal is shortened to 20 ms for the wait.
    const shortenTimeout = () => {
      const real = AbortSignal.timeout.bind(AbortSignal);
      const requested: number[] = [];
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        requested.push(ms);
        return real(20);
      });
      return requested;
    };

    it("a stalled token endpoint is abandoned after the 8 second budget", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        const requested = shortenTimeout();
        fake.token = "stall";
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(requested).toEqual([8000]);
        expect(fake.callsTo(GOOGLE_USERINFO_URL)).toHaveLength(0);
        expect(sessionCookie(res)).toBeUndefined();
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("a stalled userinfo endpoint is abandoned after the 8 second budget", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        const requested = shortenTimeout();
        fake.userinfo = "stall";
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(requested).toEqual([8000, 8000]);
        expect(sessionCookie(res)).toBeUndefined();
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });

    it("an unreachable Google (fetch rejects)", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, get, start, countUsers } = await googleApp();
      try {
        const real = globalThis.fetch;
        vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.startsWith(app.base)) return real(input, init);
          throw new TypeError("fetch failed");
        });
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(failed);
        expect(countUsers()).toBe(0);
      } finally {
        await app.close();
      }
    });
  });

  describe("accounts", () => {
    const ok = `${TEST_ORIGIN}/?auth=google`;

    it("sends the code and client credentials to the token endpoint, and the access token to userinfo", async () => {
      const { app, fake, get, start } = await googleApp();
      try {
        const { state, cookie } = await start();
        await get(`/api/auth/google/callback?code=the-code&state=${state}`, cookie);
        const [token] = fake.callsTo(GOOGLE_TOKEN_URL);
        const form = new URLSearchParams(String(token.init?.body));
        expect(token.init?.method).toBe("POST");
        expect(Object.fromEntries(form)).toEqual({
          code: "the-code",
          client_id: GOOGLE.clientId,
          client_secret: GOOGLE.clientSecret,
          redirect_uri: `${app.ctx.publicApiUrl}/api/auth/google/callback`,
          grant_type: "authorization_code",
        });
        const [info] = fake.callsTo(GOOGLE_USERINFO_URL);
        expect(new Headers(info.init?.headers).get("authorization")).toBe("Bearer fake-access-token");
      } finally {
        await app.close();
      }
    });

    it("creates a new account for a new Google user, email verified, and signs them in", async () => {
      const { app, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(ok);
        const session = sessionCookie(res)!;
        expect(session).toMatch(/HttpOnly/i);
        expect(countUsers()).toBe(1);
        const created = app.ctx.repos.users.findByGoogleSub("g-1")!;
        expect(created.email).toBe("google.user@example.com");
        expect(created.displayName).toBe("Google User");
        expect(created.emailVerified).toBe(true);
        // No password was set, so only Google signs this account in.
        expect(app.ctx.repos.users.findCredentials(created.email)?.passwordHash).toBeNull();
        const me = await fetch(`${app.base}/api/auth/me`, { headers: { cookie: session.split(";")[0] } });
        expect((await me.json()).user.id).toBe(created.id);
      } finally {
        await app.close();
      }
    });

    it("a new user without a name gets the email local part as display name", async () => {
      const { app, fake, get, start } = await googleApp();
      try {
        fake.userinfo = { body: { sub: "g-2", email: "Nameless@Example.com", email_verified: true } };
        const { state, cookie } = await start();
        await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        const created = app.ctx.repos.users.findByGoogleSub("g-2")!;
        expect(created.email).toBe("nameless@example.com");
        expect(created.displayName).toBe("Nameless");
      } finally {
        await app.close();
      }
    });

    it("links an existing account that has the same verified email, with no duplicate user", async () => {
      const { app, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        const existing = app.ctx.repos.users.create({ email: "Google.User@example.com", passwordHash: "hash-kept", displayName: "Old Name", emailVerified: true });
        expect(countUsers()).toBe(1);
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(ok);
        const session = sessionCookie(res)!;
        expect(countUsers()).toBe(1);
        const linked = app.ctx.repos.users.findByGoogleSub("g-1")!;
        expect(linked.id).toBe(existing.id);
        expect(linked.displayName).toBe("Old Name");
        // A proven email keeps its password: linking adds a way in, it does not take one away.
        expect(app.ctx.repos.users.findCredentials(existing.email)?.passwordHash).toBe("hash-kept");
        const me = await fetch(`${app.base}/api/auth/me`, { headers: { cookie: session.split(";")[0] } });
        expect((await me.json()).user.id).toBe(existing.id);
      } finally {
        await app.close();
      }
    });

    it("an account registered with a password but never confirmed is claimed: password and sessions are dropped", async () => {
      const { app, get, start, countUsers } = await googleApp();
      try {
        const squatter = app.client();
        await squatter.register("google.user@example.com", "squatter password");
        expect((await squatter.get("/api/auth/me")).body.user).not.toBeNull();
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(ok);
        expect(countUsers()).toBe(1);
        const user = app.ctx.repos.users.findByGoogleSub("g-1")!;
        expect(user.emailVerified).toBe(true);
        expect(app.ctx.repos.users.findCredentials(user.email)?.passwordHash).toBeNull();
        expect((await squatter.get("/api/auth/me")).body.user).toBeNull();
        expect((await app.client().post("/api/auth/login", { email: user.email, password: "squatter password" })).status).toBe(401);
      } finally {
        await app.close();
      }
    });

    it("refuses email_verified=false when the email matches an existing account, and links nothing", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        const existing = app.ctx.repos.users.create({ email: "google.user@example.com", passwordHash: "hash", displayName: "Owner", emailVerified: true });
        fake.userinfo = { body: { sub: "g-evil", email: "google.user@example.com", email_verified: false } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth_error=google_failed`);
        expect(sessionCookie(res)).toBeUndefined();
        expect(countUsers()).toBe(1);
        expect(app.ctx.repos.users.findByGoogleSub("g-evil")).toBeUndefined();
        expect(app.ctx.repos.users.findCredentials(existing.email)?.googleSub).toBeNull();
      } finally {
        await app.close();
      }
    });

    it("an unverified Google email for a new address creates an account whose email stays unverified", async () => {
      const { app, fake, get, start } = await googleApp();
      try {
        fake.userinfo = { body: { sub: "g-3", email: "fresh@example.com", email_verified: false } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(ok);
        expect(app.ctx.repos.users.findByGoogleSub("g-3")?.emailVerified).toBe(false);
      } finally {
        await app.close();
      }
    });

    it("a returning Google user signs in to the same account, without a duplicate", async () => {
      const { app, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        for (let i = 0; i < 2; i++) {
          const { state, cookie } = await start();
          const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
          expect(res.headers.get("location")).toBe(ok);
          expect(sessionCookie(res)).toBeDefined();
        }
        expect(countUsers()).toBe(1);
      } finally {
        await app.close();
      }
    });

    it("refuses an email already linked to a different Google account", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { app, fake, get, start, sessionCookie, countUsers } = await googleApp();
      try {
        app.ctx.repos.users.create({ email: "google.user@example.com", displayName: "Owner", googleSub: "g-owner", emailVerified: true });
        fake.userinfo = { body: { sub: "g-other", email: "google.user@example.com", email_verified: true } };
        const { state, cookie } = await start();
        const res = await get(`/api/auth/google/callback?code=c&state=${state}`, cookie);
        expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth_error=google_failed`);
        expect(sessionCookie(res)).toBeUndefined();
        expect(countUsers()).toBe(1);
      } finally {
        await app.close();
      }
    });
  });
});

describe("Google sign-up needs the Terms and Privacy tick", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("start without the tick sets no terms flag; with it, a short-lived HttpOnly one", async () => {
    const { app, start } = await googleApp();
    try {
      const without = await start(false);
      // Any terms cookie left from an earlier try is cleared, never set.
      expect(without.res.headers.getSetCookie().some((c) => c.startsWith("tv_oauth_terms=1"))).toBe(false);
      const withTick = await start(true);
      const cookie = withTick.res.headers.getSetCookie().find((c) => c.startsWith("tv_oauth_terms="))!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toContain("Path=/api/auth/google");
      expect(cookie).toContain("Max-Age=600");
    } finally {
      await app.close();
    }
  });

  it("does not create an account for a new Google user who did not tick, and says why", async () => {
    const { app, fake, start, sessionCookie, countUsers } = await googleApp();
    try {
      fake.token = { body: { access_token: "t" } };
      const { state, cookie } = await start(false);
      const res = await fetch(`${app.base}/api/auth/google/callback?code=c&state=${state}`, { redirect: "manual", headers: { cookie } });
      expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth_error=google_terms`);
      expect(sessionCookie(res)).toBeUndefined();
      expect(countUsers()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("creates the account with the terms version recorded when the box was ticked", async () => {
    const { app, start, sessionCookie, countUsers } = await googleApp();
    try {
      const { state, cookie } = await start(true);
      const res = await fetch(`${app.base}/api/auth/google/callback?code=c&state=${state}`, { redirect: "manual", headers: { cookie } });
      expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth=google`);
      expect(sessionCookie(res)).toBeDefined();
      expect(countUsers()).toBe(1);
      expect(app.ctx.db.prepare("SELECT terms_version AS v, terms_accepted_at AS at FROM users").get()).toMatchObject({ v: "draft-2026-12" });
    } finally {
      await app.close();
    }
  });

  it("still signs an existing Google user in without the tick (nothing is created)", async () => {
    const { app, start, sessionCookie, countUsers } = await googleApp();
    try {
      const first = await start(true);
      await fetch(`${app.base}/api/auth/google/callback?code=c&state=${first.state}`, { redirect: "manual", headers: { cookie: first.cookie } });
      const again = await start(false);
      const res = await fetch(`${app.base}/api/auth/google/callback?code=c&state=${again.state}`, { redirect: "manual", headers: { cookie: again.cookie } });
      expect(res.headers.get("location")).toBe(`${TEST_ORIGIN}/?auth=google`);
      expect(sessionCookie(res)).toBeDefined();
      expect(countUsers()).toBe(1);
    } finally {
      await app.close();
    }
  });
});
