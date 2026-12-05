import { PROD_LOGIN_LIMIT } from "./rateLimit.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TERMS_VERSION } from "../legal.js";
import { startTestApp, TEST_ORIGIN } from "../test/harness.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

describe("auth", () => {
  it("registers, sets an httpOnly Lax cookie and returns the account with plan limits", async () => {
    const c = app.client();
    const res = await c.register();
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: "trader@example.com", displayName: "Trader", plan: "free" });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.plan.limits.charts).toBe(8);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^tv_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const me = await c.get("/api/auth/me");
    expect(me.body.user.email).toBe("trader@example.com");
  });

  it("needs the Terms and Privacy box ticked and records when and which version", async () => {
    const c = app.client();
    const without = await c.post("/api/auth/register", { email: "t@example.com", password: "long enough pw" });
    expect(without.status).toBe(400);
    expect(without.body.error).toMatch(/Terms and the Privacy Policy/);
    const unticked = await c.post("/api/auth/register", { email: "t@example.com", password: "long enough pw", acceptedTerms: false });
    expect(unticked.status).toBe(400);
    expect(app.ctx.db.prepare("SELECT count(*) AS n FROM users").get()).toEqual({ n: 0 });

    const before = Date.now();
    const ok = await c.register("t@example.com");
    expect(ok.status).toBe(201);
    const row = app.ctx.db.prepare("SELECT terms_accepted_at AS at, terms_version AS v FROM users WHERE email = ?").get("t@example.com") as { at: number; v: string };
    expect(row.v).toBe(TERMS_VERSION);
    expect(row.at).toBeGreaterThanOrEqual(before);
    // The payload does not carry the consent fields.
    expect(JSON.stringify(ok.body)).not.toMatch(/terms/i);
  });

  it("rejects invalid input and duplicate emails", async () => {
    const c = app.client();
    expect((await c.post("/api/auth/register", { email: "nope", password: "short" })).status).toBe(400);
    await c.register();
    const dup = await app.client().register("TRADER@example.com");
    expect(dup.status).toBe(409);
  });

  it("caps how often one IP can learn that an address is taken (probing lists of addresses)", async () => {
    await app.client().register("taken@example.com");
    const answers: number[] = [];
    for (let i = 0; i < 5; i++) answers.push((await app.client().register("taken@example.com")).status);
    // The first `TAKEN_EMAIL_LIMIT.max` answers say "exists"; after that the IP gets a plain 429.
    expect(answers).toEqual([409, 409, 409, 429, 429]);
    // A new address still registers (the cap is on "taken" answers only).
    expect((await app.client().register("fresh@example.com")).status).toBe(201);
  });

  it("logs in with the right password only, case-insensitively by email", async () => {
    await app.client().register();
    const bad = await app.client().post("/api/auth/login", { email: "trader@example.com", password: "wrong password" });
    expect(bad.status).toBe(401);
    const unknown = await app.client().post("/api/auth/login", { email: "ghost@example.com", password: "whatever1" });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe(bad.body.error);

    const c = app.client();
    const ok = await c.post("/api/auth/login", { email: "Trader@Example.com", password: "correct horse battery" });
    expect(ok.status).toBe(200);
    expect((await c.get("/api/auth/me")).body.user.email).toBe("trader@example.com");
  });

  it("logout revokes the session even if the old cookie is replayed", async () => {
    const c = app.client();
    await c.register();
    const stolen = c.cookie;
    expect((await c.post("/api/auth/logout")).status).toBe(204);
    expect(c.cookie).toBe("");
    expect((await c.get("/api/auth/me")).body.user).toBeNull();

    const replay = app.client();
    replay.cookie = stolen;
    const gone = await replay.get("/api/state");
    expect(gone.status).toBe(401);
    // Clients sign out on this code; a wrong password (login) never carries it.
    expect(gone.body).toEqual({ error: "Sign in required", code: "auth_required" });
    expect((await app.client().post("/api/auth/login", { email: "trader@example.com", password: "wrong password" })).body.code).toBeUndefined();
  });

  it("ignores forged or garbage cookies", async () => {
    const c = app.client();
    c.cookie = "tv_session=not-a-jwt";
    expect((await c.get("/api/auth/me")).body.user).toBeNull();
  });

  it("rate-limits login attempts per IP", async () => {
    await app.close();
    app = await startTestApp({ loginLimit: { windowMs: 60_000, max: 3 } });
    const c = app.client();
    const attempt = () => c.post("/api/auth/login", { email: "a@example.com", password: "whatever1" });
    for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(401);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("with the production login limit, the 11th wrong password in 15 minutes is a 429 with a readable message", async () => {
    await app.close();
    app = await startTestApp({ loginLimit: PROD_LOGIN_LIMIT });
    const c = app.client();
    const attempt = () => c.post("/api/auth/login", { email: "a@example.com", password: "whatever1" });
    for (let i = 0; i < PROD_LOGIN_LIMIT.max; i++) expect((await attempt()).status).toBe(401);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "Too many attempts. Try again later." });
    expect(Number(limited.headers.get("retry-after"))).toBeLessThanOrEqual(15 * 60);
    expect(PROD_LOGIN_LIMIT).toEqual({ windowMs: 15 * 60_000, max: 10 });
  });

  it("blocks state-changing requests from foreign origins but allows the frontend", async () => {
    const c = app.client();
    const body = { email: "x@example.com", password: "long enough pw", acceptedTerms: true };
    const evil = await c.request("POST", "/api/auth/register", body, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const ok = await c.request("POST", "/api/auth/register", body, { origin: TEST_ORIGIN });
    expect(ok.status).toBe(201);
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    expect(ok.headers.get("access-control-allow-origin")).toBe(TEST_ORIGIN);
  });

  it("reports providers, plans, health and supports the dev upgrade", async () => {
    const c = app.client();
    expect((await c.get("/api/auth/providers")).body).toEqual({ password: true, google: false, passwordReset: true });
    expect((await c.get("/api/plans")).body.plans.map((p: { id: string }) => p.id)).toEqual(["free", "pro"]);
    expect((await c.get("/api/health")).body).toMatchObject({ ok: true, db: "ok" });

    expect((await c.post("/api/billing/dev-upgrade", { plan: "pro" })).status).toBe(401);
    await c.register();
    const up = await c.post("/api/billing/dev-upgrade", { plan: "pro" });
    expect(up.body.user.plan).toBe("pro");
    expect((await c.get("/api/auth/me")).body.plan.limits.webhooks).toBe(true);
  });
});
