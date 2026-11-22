import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestApp, type TestClient } from "../test/harness.js";
import { findOrCreate } from "./google.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

const google = (over: object = {}) => ({ sub: "google-1", email: "victim@example.com", email_verified: true, name: "Victim", ...over });

describe("Google sign-in linking by email", () => {
  it("takes over an unverified password account: the squatter's password and sessions stop working", async () => {
    const attacker: TestClient = app.client();
    expect((await attacker.register("victim@example.com", "attacker-password")).status).toBe(201);
    expect((await attacker.get("/api/auth/me")).body.user).toBeTruthy();

    const user = findOrCreate(app.ctx, google());
    expect(user.emailVerified).toBe(true);

    expect((await attacker.get("/api/auth/me")).body.user).toBeNull();
    const login = await app.client().post("/api/auth/login", { email: "victim@example.com", password: "attacker-password" });
    expect(login.status).toBe(401);
    expect(app.ctx.repos.users.findByGoogleSub("google-1")?.id).toBe(user.id);
  });

  it("links a verified account without touching its password", async () => {
    const owner = app.client();
    await owner.register("victim@example.com", "owner-password");
    const id = app.ctx.repos.users.findByEmail("victim@example.com")!.id;
    app.ctx.repos.users.markEmailVerified(id);

    expect(findOrCreate(app.ctx, google()).id).toBe(id);
    expect((await owner.get("/api/auth/me")).body.user).toBeTruthy();
    expect((await app.client().post("/api/auth/login", { email: "victim@example.com", password: "owner-password" })).status).toBe(200);
  });

  it("refuses unverified Google emails and a second Google account for the same email", async () => {
    await app.client().register("victim@example.com", "owner-password");
    expect(() => findOrCreate(app.ctx, google({ email_verified: false }))).toThrow();
    findOrCreate(app.ctx, google());
    expect(() => findOrCreate(app.ctx, google({ sub: "google-2" }))).toThrow();
  });
});

describe("Google and email confirmation", () => {
  it("creates new Google accounts already confirmed", () => {
    expect(findOrCreate(app.ctx, google({ email: "new@example.com", sub: "g-new" })).emailVerified).toBe(true);
  });

  it("confirms a linked account the next time Google vouches for the same address", () => {
    const user = findOrCreate(app.ctx, google({ email: "late@example.com", sub: "g-late", email_verified: false }));
    expect(user.emailVerified).toBe(false);
    expect(findOrCreate(app.ctx, google({ email: "late@example.com", sub: "g-late" })).emailVerified).toBe(true);
    expect(app.ctx.repos.users.findById(user.id)?.emailVerified).toBe(true);
  });

  it("voids reset links the squatter asked for before Google claimed the account", async () => {
    await app.client().register("victim@example.com", "attacker-password");
    await app.client().post("/api/auth/forgot", { email: "victim@example.com" });
    await new Promise((r) => setTimeout(r, 20));
    const mail = app.outbox.find((m) => /password/.test(m.subject))!;
    const token = /#token=([\w-]+)/.exec(mail.text)![1];
    findOrCreate(app.ctx, google());
    expect((await app.client().post("/api/auth/reset", { token, password: "taking it back" })).status).toBe(400);
  });
});

describe("password length", () => {
  it("rejects passwords bcrypt would truncate (over 72 bytes)", async () => {
    const c = app.client();
    expect((await c.register("long@example.com", "a".repeat(73))).status).toBe(400);
    // 36 two-byte characters = 72 bytes is fine; 37 is not.
    expect((await c.register("utf8@example.com", "é".repeat(37))).status).toBe(400);
    expect((await c.register("utf8@example.com", "é".repeat(36))).status).toBe(201);
    expect((await c.post("/api/account/password", { currentPassword: "é".repeat(36), newPassword: "b".repeat(73) })).status).toBe(400);
  });
});
