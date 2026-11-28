import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMailer } from "../mail/index.js";
import { offTransport } from "../mail/transports.js";
import { startTestApp } from "../test/harness.js";
import { FORGOT_RESPONSE } from "./recovery.js";
import { sessionEvents } from "./sessionEvents.js";
import { authTokensRepo, TOKEN_TTL_MS } from "./tokens.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

const EMAIL = "trader@example.com";
const PASSWORD = "correct horse battery";

/** The token in the newest mail to `to` (links carry it in the fragment). */
function lastToken(to = EMAIL, subject?: RegExp): string {
  const mail = [...app.outbox].reverse().find((m) => m.to === to && (!subject || subject.test(m.subject)));
  const match = mail && /#token=([A-Za-z0-9_-]+)/.exec(mail.text);
  if (!match) throw new Error(`no link mailed to ${to}`);
  return match[1];
}

/** Mail goes out after /forgot answers, so give the microtask a moment. */
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("forgot password", () => {
  it("answers the same for known and unknown addresses and only mails real accounts", async () => {
    await app.client().register();
    app.outbox.length = 0;
    const known = await app.client().post("/api/auth/forgot", { email: "Trader@Example.com" });
    const unknown = await app.client().post("/api/auth/forgot", { email: "ghost@example.com" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    await settle();
    expect(app.outbox.map((m) => m.to)).toEqual([EMAIL]);
    const mail = app.outbox[0];
    expect(mail.subject).toMatch(/new Depthwise password/);
    expect(mail.from).toBe("Depthwise <test@localhost>");
    expect(mail.text).toContain("http://localhost:3000/reset-password#token=");
    expect(mail.html).toContain("reset-password#token=");
  });

  it("validates the address format", async () => {
    expect((await app.client().post("/api/auth/forgot", { email: "nope" })).status).toBe(400);
  });

  it("rate-limits per IP with Retry-After", async () => {
    await app.close();
    app = await startTestApp({ mailLimit: { windowMs: 60_000, max: 2 } });
    const c = app.client();
    for (let i = 0; i < 2; i++) expect((await c.post("/api/auth/forgot", { email: `x${i}@example.com` })).status).toBe(200);
    const limited = await c.post("/api/auth/forgot", { email: "x9@example.com" });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("caps mail per address silently, so one inbox can't be flooded", async () => {
    await app.close();
    app = await startTestApp({ mailLimit: { windowMs: 60_000, max: 50 }, accountMailLimit: { windowMs: 60_000, max: 2 } });
    await app.client().register();
    await settle();
    app.outbox.length = 0;
    for (let i = 0; i < 4; i++) expect((await app.client().post("/api/auth/forgot", { email: EMAIL })).status).toBe(200);
    await settle();
    expect(app.outbox).toHaveLength(2);
  });
});

describe("forgot password: the per-address budget", () => {
  const from = (c: ReturnType<typeof app.client>, ip: string) => c.request("POST", "/api/auth/forgot", { email: EMAIL }, { "x-forwarded-for": ip });

  async function startBehindProxy(accountMailLimit: { windowMs: number; max: number }) {
    await app.close();
    app = await startTestApp({ mailLimit: { windowMs: 60_000, max: 500 }, accountMailLimit }, undefined, { trustProxy: true });
    await app.client().register();
    await settle();
    app.outbox.length = 0;
  }

  it("does not let one address's requests from another IP use up the owner's own mail", async () => {
    await startBehindProxy({ windowMs: 60_000, max: 2 });
    for (let i = 0; i < 5; i++) expect((await from(app.client(), "203.0.113.9")).status).toBe(200);
    await settle();
    expect(app.outbox).toHaveLength(2);
    app.outbox.length = 0;
    expect((await from(app.client(), "198.51.100.7")).status).toBe(200);
    await settle();
    expect(app.outbox.map((m) => m.to)).toEqual([EMAIL]);
  });

  it("counts every IPv6 address of one /64 as one requester (SEC2 item 4)", async () => {
    await startBehindProxy({ windowMs: 60_000, max: 2 });
    for (let i = 0; i < 6; i++) expect((await from(app.client(), `2001:db8:1:2:${i + 1}::${i + 7}`)).status).toBe(200);
    await settle();
    expect(app.outbox).toHaveLength(2);
    // Another /64 is another requester with its own budget.
    app.outbox.length = 0;
    expect((await from(app.client(), "2001:db8:1:3::1")).status).toBe(200);
    await settle();
    expect(app.outbox).toHaveLength(1);
  });

  it("answers the same and logs one line, without the address, when the ceiling holds a mail back (SEC2 item 6a)", async () => {
    await startBehindProxy({ windowMs: 60_000, max: 2 }); // ceiling = 6 mails to one inbox
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const bodies: unknown[] = [];
      for (let i = 0; i < 8; i++) bodies.push((await from(app.client(), `192.0.2.${i + 1}`)).body);
      await settle();
      expect(app.outbox).toHaveLength(6);
      const unknown = (await app.client().request("POST", "/api/auth/forgot", { email: "nobody@example.com" }, { "x-forwarded-for": "192.0.2.99" })).body;
      for (const b of [...bodies, unknown]) expect(b).toEqual(FORGOT_RESPONSE);
      expect(FORGOT_RESPONSE.message).toMatch(/If you do not get the email within a few minutes, try again later\./);
      expect(FORGOT_RESPONSE.message).not.toMatch(/[\u2013\u2014]/);
      const lines = warn.mock.calls.map((c) => c.join(" ")).filter((l) => /ceiling/i.test(l));
      expect(lines).toHaveLength(2); // the 7th and the 8th request
      for (const l of lines) expect(l).not.toContain("example.com");
    } finally {
      warn.mockRestore();
    }
  });

  it("still keeps a ceiling on mail to one inbox from many addresses", async () => {
    await startBehindProxy({ windowMs: 60_000, max: 2 });
    for (let i = 0; i < 30; i++) await from(app.client(), `192.0.2.${i + 1}`);
    await settle();
    expect(app.outbox.length).toBeGreaterThan(2);
    expect(app.outbox.length).toBeLessThanOrEqual(6);
  });
});

describe("reset password", () => {
  async function requestReset() {
    await app.client().post("/api/auth/forgot", { email: EMAIL });
    await settle();
    return lastToken(EMAIL, /password/);
  }

  it("sets the new password, revokes every session and can't be reused", async () => {
    const a = app.client();
    await a.register();
    const b = app.client();
    await b.post("/api/auth/login", { email: EMAIL, password: PASSWORD });
    const revoked = vi.fn();
    sessionEvents.on("revoked", revoked);

    const token = await requestReset();
    const check = await app.client().post("/api/auth/reset/check", { token });
    expect(check.body).toEqual({ status: "valid", email: EMAIL });

    const res = await a.post("/api/auth/reset", { token, password: "brand new secret" });
    sessionEvents.off("revoked", revoked);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, email: EMAIL });
    expect(revoked).toHaveBeenCalled();
    // Both browsers are signed out, including the one that made the request.
    expect(a.cookie).toBe("");
    expect((await b.get("/api/auth/me")).body.user).toBeNull();
    expect(app.ctx.db.prepare("SELECT count(*) AS n FROM sessions").get()?.n).toBe(0);

    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: PASSWORD })).status).toBe(401);
    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: "brand new secret" })).status).toBe(200);

    const reuse = await app.client().post("/api/auth/reset", { token, password: "another new one" });
    expect(reuse.status).toBe(400);
    expect(reuse.body.code).toBe("used");
    expect((await app.client().post("/api/auth/reset/check", { token })).body).toEqual({ status: "used" });
  });

  it("applies the signup password policy without burning the link", async () => {
    await app.client().register();
    const token = await requestReset();
    const short = await app.client().post("/api/auth/reset", { token, password: "short" });
    expect(short.status).toBe(400);
    expect(short.body.issues[0].path).toBe("password");
    const long = await app.client().post("/api/auth/reset", { token, password: "x".repeat(73) });
    expect(long.status).toBe(400);
    expect((await app.client().post("/api/auth/reset", { token, password: "long enough now" })).status).toBe(200);
  });

  it("refuses expired links", async () => {
    await app.client().register();
    const token = await requestReset();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + TOKEN_TTL_MS.reset + 1000);
    const res = await app.client().post("/api/auth/reset", { token, password: "too late anyway" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("expired");
    expect((await app.client().post("/api/auth/reset/check", { token })).body).toEqual({ status: "expired" });
  });

  it("refuses unknown and superseded links", async () => {
    await app.client().register();
    const first = await requestReset();
    const second = await requestReset();
    expect(first).not.toBe(second);
    const old = await app.client().post("/api/auth/reset", { token: first, password: "should not work" });
    expect(old.status).toBe(400);
    expect(old.body.code).toBe("invalid");
    const bogus = await app.client().post("/api/auth/reset", { token: "A".repeat(43), password: "should not work" });
    expect(bogus.body.code).toBe("invalid");
    expect((await app.client().post("/api/auth/reset/check", { token: "nope" })).body).toEqual({ status: "unknown" });
    // The token never travels in a query string (proxies and CDNs log those).
    expect((await app.client().get(`/api/auth/reset?token=${second}`)).status).toBe(404);
    expect((await app.client().get(`/api/auth/verify?token=${second}`)).status).toBe(404);
  });

  it("confirms the email it was sent to", async () => {
    await app.client().register();
    expect(app.ctx.repos.users.findByEmail(EMAIL)?.emailVerified).toBe(false);
    const token = await requestReset();
    await app.client().post("/api/auth/reset", { token, password: "brand new secret" });
    expect(app.ctx.repos.users.findByEmail(EMAIL)?.emailVerified).toBe(true);
  });

  it("is voided by a password change made while signed in", async () => {
    const c = app.client();
    await c.register();
    const token = await requestReset();
    expect((await c.post("/api/account/password", { currentPassword: PASSWORD, newPassword: "changed it myself" })).status).toBe(204);
    expect((await app.client().post("/api/auth/reset", { token, password: "attacker wins?" })).status).toBe(400);
  });
});

describe("email confirmation", () => {
  it("mails a link on registration; the user can sign in unconfirmed and confirm later", async () => {
    const c = app.client();
    const reg = await c.register();
    expect(reg.body.user.emailVerified).toBe(false);
    await settle();
    const token = lastToken(EMAIL, /Confirm/);
    expect(app.outbox[0].text).toContain("/verify-email#token=");

    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: PASSWORD })).status).toBe(200);
    expect((await app.client().post("/api/auth/verify/check", { token })).body).toEqual({ status: "valid", email: EMAIL, action: "choose", passwordAttemptsLeft: 5 });

    // Confirmed from the browser the account registered in, so its password and session stay
    // (opening the link signed out drops them, see ownership.test.ts).
    const res = await c.post("/api/auth/verify", { token });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, verified: true, already: false, email: EMAIL });
    expect((await c.get("/api/auth/me")).body.user.emailVerified).toBe(true);

    // A second click is answered kindly; GET never used the link up.
    const again = await app.client().post("/api/auth/verify", { token });
    expect(again.status).toBe(200);
    expect(again.body.already).toBe(true);
  });

  it("resends on request, limits it, and reports when already confirmed", async () => {
    await app.close();
    app = await startTestApp({ mailLimit: { windowMs: 60_000, max: 50 }, accountMailLimit: { windowMs: 60_000, max: 2 } });
    const c = app.client();
    expect((await c.post("/api/auth/verify/send")).status).toBe(401);
    await c.register(); // first mail
    await settle();
    const first = lastToken(EMAIL, /Confirm/);
    const sent = await c.post("/api/auth/verify/send");
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ sent: true, verified: false, email: EMAIL });
    const second = lastToken(EMAIL, /Confirm/);
    expect(second).not.toBe(first);
    // The older link stopped working when the new one was issued.
    expect((await app.client().post("/api/auth/verify", { token: first })).body.code).toBe("invalid");

    const limited = await c.post("/api/auth/verify/send");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    await c.post("/api/auth/verify", { token: second });
    const done = await c.post("/api/auth/verify/send");
    expect(done.body).toMatchObject({ verified: true, sent: false });
  });

  it("refuses expired confirmation links", async () => {
    await app.client().register();
    await settle();
    const token = lastToken(EMAIL, /Confirm/);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + TOKEN_TTL_MS.verify + 1000);
    const res = await app.client().post("/api/auth/verify", { token });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("expired");
    expect(app.ctx.repos.users.findByEmail(EMAIL)?.emailVerified).toBe(false);
  });

  it("does not accept a reset link as a confirmation link or the reverse", async () => {
    await app.client().register();
    await settle();
    const verify = lastToken(EMAIL, /Confirm/);
    expect((await app.client().post("/api/auth/reset", { token: verify, password: "a fine password" })).status).toBe(400);
    await app.client().post("/api/auth/forgot", { email: EMAIL });
    await settle();
    const reset = lastToken(EMAIL, /password/);
    expect((await app.client().post("/api/auth/verify", { token: reset })).status).toBe(400);
  });

  it("only counts while the link's address is still the account email", async () => {
    await app.client().register();
    const user = app.ctx.repos.users.findByEmail(EMAIL)!;
    const token = authTokensRepo(app.ctx.db).issue(user.id, "verify", "old@example.com");
    const res = await app.client().post("/api/auth/verify", { token });
    expect(res.status).toBe(400);
    expect(app.ctx.repos.users.findByEmail(EMAIL)?.emailVerified).toBe(false);
  });

  it("says so when the server can't send mail", async () => {
    app.ctx.mail = createMailer(offTransport(), "x@localhost");
    const c = app.client();
    await c.register();
    expect((await c.get("/api/auth/providers")).body.passwordReset).toBe(false);
    const res = await c.post("/api/auth/verify/send");
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("mail_off");
    // Forgot still answers 200 so it can't be used to probe for accounts.
    expect((await c.post("/api/auth/forgot", { email: EMAIL })).status).toBe(200);
  });

  it("reports a failed send", async () => {
    app.ctx.mail = createMailer({ name: "broken", send: () => Promise.reject(new Error("smtp down")) }, "x@localhost");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const c = app.client();
    await c.register();
    const res = await c.post("/api/auth/verify/send");
    expect(res.status).toBe(502);
    expect(errors).toHaveBeenCalled();
    expect(String(errors.mock.calls[0][0])).not.toContain("#token=");
    errors.mockRestore();
  });
});
