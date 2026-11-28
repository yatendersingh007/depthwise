import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "./cookies.js";
import { startTestApp } from "../test/harness.js";
import { findOrCreate } from "./google.js";

/**
 * Security validation A, lead 1: Google can hand us an identity whose email_verified is false
 * (or absent). Such an identity may create an account, but it must not outlive the real owner
 * proving the address (a password reset or a confirmation link), or the identity that pre-created
 * the account keeps a way in after the owner recovered it.
 */
let app: Awaited<ReturnType<typeof startTestApp>>;
beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

const EMAIL = "victim@example.com";
const unverified = (over: object = {}) => ({ sub: "g-attacker", email: EMAIL, email_verified: false, name: "Victim", ...over });
const settle = () => new Promise((r) => setTimeout(r, 20));

function lastToken(subject: RegExp): string {
  const mail = [...app.outbox].reverse().find((m) => m.to === EMAIL && subject.test(m.subject));
  const match = mail && /#token=([A-Za-z0-9_-]+)/.exec(mail.text);
  if (!match) throw new Error("no link mailed");
  return match[1];
}

/** A browser session for `userId`, as the Google callback would have started it. */
function sessionCookieFor(userId: string): string {
  const session = app.ctx.repos.sessions.create(userId, app.ctx.auth.sessionTtlMs, "test");
  const token = jwt.sign({ sid: session.id }, app.ctx.auth.jwtSecret, { algorithm: "HS256", subject: userId, expiresIn: 3600 });
  return `${SESSION_COOKIE}=${token}`;
}

describe("an unverified Google identity that pre-created the account", () => {
  it("is created unverified and signs in again by its sub (the setup the lead describes)", () => {
    const user = findOrCreate(app.ctx, unverified());
    expect(user.emailVerified).toBe(false);
    expect(findOrCreate(app.ctx, unverified()).id).toBe(user.id);
    expect(() => findOrCreate(app.ctx, unverified({ sub: "g-owner", email_verified: true }))).toThrow(/another Google account/);
  });

  it("loses the account when the real owner resets the password", async () => {
    const user = findOrCreate(app.ctx, unverified());
    await app.client().post("/api/auth/forgot", { email: EMAIL });
    await settle();
    const res = await app.client().post("/api/auth/reset", { token: lastToken(/password/i), password: "owner new password" });
    expect(res.status).toBe(200);
    // The attacker's Google identity no longer maps to the account, and cannot re-link by itself.
    expect(app.ctx.repos.users.findByGoogleSub("g-attacker")).toBeUndefined();
    expect(() => findOrCreate(app.ctx, unverified())).toThrow();
    // The owner can still sign in with the new password, and Google (verified) links afterwards.
    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: "owner new password" })).status).toBe(200);
    expect(findOrCreate(app.ctx, unverified({ sub: "g-owner", email_verified: true })).id).toBe(user.id);
  });

  it("loses the account when a signed-out visitor confirms the emailed link, and its session ends", async () => {
    const user = findOrCreate(app.ctx, unverified());
    const attackerCookie = sessionCookieFor(user.id);
    const sent = await fetch(`${app.base}/api/auth/verify/send`, { method: "POST", headers: { cookie: attackerCookie } });
    expect(sent.status).toBe(200);
    await settle();
    const res = await app.client().post("/api/auth/verify", { token: lastToken(/confirm/i) });
    expect(res.status).toBe(200);
    expect(app.ctx.repos.users.findById(user.id)?.emailVerified).toBe(true);
    expect(app.ctx.repos.users.findByGoogleSub("g-attacker")).toBeUndefined();
    const me = await fetch(`${app.base}/api/auth/me`, { headers: { cookie: attackerCookie } });
    expect((await me.json()).user).toBeNull();
  });

  it("keeps its link when the person signed in as the account confirms their own address", async () => {
    const user = findOrCreate(app.ctx, unverified({ email: "own@example.com" }));
    const cookie = sessionCookieFor(user.id);
    await fetch(`${app.base}/api/auth/verify/send`, { method: "POST", headers: { cookie } });
    await settle();
    const mail = [...app.outbox].reverse().find((m) => m.to === "own@example.com")!;
    const token = /#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1];
    const res = await fetch(`${app.base}/api/auth/verify`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ token }) });
    expect(res.status).toBe(200);
    expect(app.ctx.repos.users.findByGoogleSub("g-attacker")?.emailVerified).toBe(true);
  });

  it("a Google identity that Google vouched for is never unlinked by a password reset", async () => {
    const user = findOrCreate(app.ctx, unverified({ sub: "g-good", email_verified: true }));
    await app.client().post("/api/auth/forgot", { email: EMAIL });
    await settle();
    await app.client().post("/api/auth/reset", { token: lastToken(/password/i), password: "owner new password" });
    expect(app.ctx.repos.users.findByGoogleSub("g-good")?.id).toBe(user.id);
  });
});
