import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../app.js";
import { linkTelegramChat, startTestApp, TestClient } from "../test/harness.js";

/**
 * Security S1b: opened without a session of the account, the confirm link asks the person to
 * choose (enter the password they registered with, or say they did not create the account).
 * The link is used up only by one of those actions, never by looking at it.
 */
let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

const EMAIL = "victim@example.com";
const PASSWORD = "the registered password";
const settle = () => new Promise((r) => setTimeout(r, 20));
const count = (table: string, userId: string) =>
  (app.ctx.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`).get(userId) as { n: number }).n;

function lastToken(subject: RegExp = /confirm/i): string {
  const mail = [...app.outbox].reverse().find((m) => m.to === EMAIL && subject.test(m.subject));
  const match = mail && /#token=([A-Za-z0-9_-]+)/.exec(mail.text);
  if (!match) throw new Error("no link mailed");
  return match[1];
}

/** Registers (unconfirmed), plants settings, and returns the mailed token. The `owner` client stays signed in. */
async function registered(): Promise<{ owner: TestClient; id: string; token: string }> {
  const owner = app.client();
  const reg = await owner.register(EMAIL, PASSWORD);
  expect(reg.status).toBe(201);
  const id: string = reg.body.user.id;
  await linkTelegramChat(app.ctx, id, 424242);
  expect(
    (await owner.post("/api/alerts", { name: "x", symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 1 }] })).status,
  ).toBe(201);
  app.ctx.db
    .prepare("INSERT INTO ai_byok_keys (user_id, provider, label, key_enc, key_last4, active, created_at) VALUES (?, 'openai', 'K', 'x', 'abcd', 1, ?)")
    .run(id, Date.now());
  app.ctx.db.prepare("INSERT INTO ai_byok_prefs (user_id, always_use) VALUES (?, 1)").run(id);
  await settle();
  return { owner, id, token: lastToken() };
}

const verified = (id: string) => app.ctx.repos.users.findById(id)?.emailVerified;
const canLogin = async (password: string) => (await app.client().post("/api/auth/login", { email: EMAIL, password })).status === 200;

describe("checking the link", () => {
  it("does not use it up, and says a choice is needed when no session of the account is present", async () => {
    const { id, token } = await registered();
    const stranger = app.client();
    for (let i = 0; i < 3; i++) {
      const res = await stranger.post("/api/auth/verify/check", { token });
      expect(res.body).toEqual({ status: "valid", email: EMAIL, action: "choose", passwordAttemptsLeft: 5 });
    }
    expect(verified(id)).toBe(false);
    const done = await stranger.post("/api/auth/verify", { token, choice: "not_mine" });
    expect(done.status).toBe(200);
  });

  it("a GET of the confirm path or of the page's route does not use it up either", async () => {
    const { id, token } = await registered();
    await fetch(`${app.base}/api/auth/verify?token=${token}`);
    await fetch(`${app.base}/api/auth/verify/check?token=${token}`);
    expect(verified(id)).toBe(false);
    expect((await app.client().post("/api/auth/verify/check", { token })).body.status).toBe("valid");
  });

  it("says to confirm silently when the request carries a live session of that account", async () => {
    const { owner, token } = await registered();
    expect((await owner.post("/api/auth/verify/check", { token })).body).toEqual({ status: "valid", email: EMAIL, action: "confirm" });
  });

  it("a session of another account does not count", async () => {
    const { token } = await registered();
    const other = app.client();
    await other.register("someone.else@example.com", "another password 1");
    expect((await other.post("/api/auth/verify/check", { token })).body.action).toBe("choose");
  });

  it("does not offer a choice for an account that has nothing to protect (already confirmed)", async () => {
    const { id, token } = await registered();
    app.ctx.repos.users.markEmailVerified(id);
    expect((await app.client().post("/api/auth/verify/check", { token })).body.action).toBe("confirm");
  });
});

describe("opened with a live session of that account", () => {
  it("confirms silently, keeping the password, sessions and settings", async () => {
    const { owner, id, token } = await registered();
    const res = await owner.post("/api/auth/verify", { token });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, verified: true, already: false, email: EMAIL });
    expect(res.body.passwordCleared).toBeUndefined();
    expect(verified(id)).toBe(true);
    expect((await owner.get("/api/auth/me")).body.user.emailVerified).toBe(true);
    expect(await canLogin(PASSWORD)).toBe(true);
    expect(count("alerts", id)).toBe(1);
  });
});

describe("opened without a session of that account", () => {
  it("refuses to confirm without a choice, and the link still works afterwards", async () => {
    const { owner, id, token } = await registered();
    const res = await app.client().post("/api/auth/verify", { token });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("choice_required");
    expect(verified(id)).toBe(false);
    expect((await owner.get("/api/auth/me")).body.user).not.toBeNull();
    expect(await canLogin(PASSWORD)).toBe(true);
    expect((await app.client().post("/api/auth/verify/check", { token })).body.status).toBe("valid");
  });

  describe("choosing to enter the password", () => {
    it("confirms the email and keeps the password, the sessions and the settings", async () => {
      const { owner, id, token } = await registered();
      const res = await app.client().post("/api/auth/verify", { token, choice: "password", password: PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, verified: true, already: false, email: EMAIL });
      expect(res.body.passwordCleared).toBeUndefined();
      expect(verified(id)).toBe(true);
      expect((await owner.get("/api/auth/me")).body.user).not.toBeNull();
      expect(await canLogin(PASSWORD)).toBe(true);
      expect(count("alerts", id)).toBe(1);
      expect(count("alert_channels", id)).toBe(1);
      expect(count("ai_byok_keys", id)).toBe(1);
      // The link is used up now.
      expect((await app.client().post("/api/auth/verify/check", { token })).body.status).toBe("used");
    });

    it("a wrong password confirms nothing, clears nothing and does not use the link up", async () => {
      const { owner, id, token } = await registered();
      const res = await app.client().post("/api/auth/verify", { token, choice: "password", password: "not the password" });
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ code: "wrong_password", passwordAttemptsLeft: 4 });
      expect(verified(id)).toBe(false);
      expect((await owner.get("/api/auth/me")).body.user).not.toBeNull();
      expect(await canLogin(PASSWORD)).toBe(true);
      expect(count("alerts", id)).toBe(1);
      const check = await app.client().post("/api/auth/verify/check", { token });
      expect(check.body).toEqual({ status: "valid", email: EMAIL, action: "choose", passwordAttemptsLeft: 4 });
    });

    it("a missing password counts as a wrong one", async () => {
      const { id, token } = await registered();
      const res = await app.client().post("/api/auth/verify", { token, choice: "password" });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("wrong_password");
      expect(verified(id)).toBe(false);
    });

    it("allows 5 wrong passwords, then refuses the password path (even the right one) and offers only the other", async () => {
      const { id, token } = await registered();
      const c = app.client();
      for (let i = 1; i <= 5; i++) {
        const res = await c.post("/api/auth/verify", { token, choice: "password", password: `wrong ${i}` });
        expect(res.status).toBe(401);
        expect(res.body.passwordAttemptsLeft).toBe(5 - i);
      }
      const locked = await c.post("/api/auth/verify", { token, choice: "password", password: PASSWORD });
      expect(locked.status).toBe(429);
      expect(locked.body).toMatchObject({ code: "password_locked", passwordAttemptsLeft: 0 });
      expect(verified(id)).toBe(false);
      expect((await c.post("/api/auth/verify/check", { token })).body).toEqual({ status: "valid", email: EMAIL, action: "choose", passwordAttemptsLeft: 0 });
      // The second path still works.
      const second = await c.post("/api/auth/verify", { token, choice: "not_mine" });
      expect(second.status).toBe(200);
      expect(second.body.passwordCleared).toBe(true);
    });

    it("the attempt count follows the token, not the visitor", async () => {
      const { token } = await registered();
      for (let i = 0; i < 5; i++) await app.client().post("/api/auth/verify", { token, choice: "password", password: "nope nope" });
      const res = await app.client().post("/api/auth/verify", { token, choice: "password", password: PASSWORD });
      expect(res.status).toBe(429);
    });

    it("guesses sent in parallel can't get past the cap", async () => {
      const { id, token } = await registered();
      const c = app.client();
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => c.post("/api/auth/verify", { token, choice: "password", password: `guess ${i}` })));
      expect(results.filter((r) => r.status === 401)).toHaveLength(5);
      expect(results.filter((r) => r.status === 429)).toHaveLength(7);
      expect((await c.post("/api/auth/verify", { token, choice: "password", password: PASSWORD })).status).toBe(429);
      expect(verified(id)).toBe(false);
    });

    it("the cap survives a server restart (a second app over the same database)", async () => {
      const { id, token } = await registered();
      for (let i = 0; i < 5; i++) await app.client().post("/api/auth/verify", { token, choice: "password", password: `nope ${i}` });
      // A restart: new routes (and any in-process state) over the same database file.
      const server = createServer(createApp(app.ctx));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const restarted = new TestClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      try {
        expect((await restarted.post("/api/auth/verify/check", { token })).body).toMatchObject({ action: "choose", passwordAttemptsLeft: 0 });
        const locked = await restarted.post("/api/auth/verify", { token, choice: "password", password: PASSWORD });
        expect(locked.status).toBe(429);
        expect(verified(id)).toBe(false);
        expect((await restarted.post("/api/auth/verify", { token, choice: "not_mine" })).status).toBe(200);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it("a new link starts with a fresh allowance", async () => {
      const { owner, token } = await registered();
      for (let i = 0; i < 5; i++) await app.client().post("/api/auth/verify", { token, choice: "password", password: "nope nope" });
      expect((await owner.post("/api/auth/verify/send")).status).toBe(200);
      await settle();
      const fresh = lastToken();
      expect(fresh).not.toBe(token);
      expect((await app.client().post("/api/auth/verify/check", { token: fresh })).body.passwordAttemptsLeft).toBe(5);
    });

    it("is also limited per address of the caller by the existing token budget", async () => {
      const { token } = await registered();
      const c = app.client();
      let last = 0;
      for (let i = 0; i < 40; i++) last = (await c.post("/api/auth/verify/check", { token })).status;
      expect(last).toBe(429);
    });
  });

  describe("choosing 'I did not create this account'", () => {
    it("confirms the email, clears the password, revokes every session and wipes what was planted", async () => {
      const { owner, id, token } = await registered();
      await owner.post("/api/alerts/push", {
        endpoint: "https://fcm.googleapis.com/fcm/send/planted-device",
        keys: { p256dh: "p", auth: "a" },
      });
      expect(count("alert_push_subscriptions", id)).toBe(1);
      const res = await app.client().post("/api/auth/verify", { token, choice: "not_mine" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, verified: true, already: false, email: EMAIL, passwordCleared: true });
      expect(verified(id)).toBe(true);
      expect((await owner.get("/api/auth/me")).body.user).toBeNull();
      expect(await canLogin(PASSWORD)).toBe(false);
      for (const t of ["alert_push_subscriptions", "alert_channels", "alerts", "ai_byok_keys", "ai_byok_prefs"]) expect(count(t, id)).toBe(0);
    });

    it("needs no password, and a password sent along is ignored", async () => {
      const { id, token } = await registered();
      const res = await app.client().post("/api/auth/verify", { token, choice: "not_mine", password: "whatever" });
      expect(res.status).toBe(200);
      expect(verified(id)).toBe(true);
    });

    it("works after the password allowance is spent", async () => {
      const { token } = await registered();
      for (let i = 0; i < 5; i++) await app.client().post("/api/auth/verify", { token, choice: "password", password: "nope nope" });
      expect((await app.client().post("/api/auth/verify", { token, choice: "not_mine" })).status).toBe(200);
    });

    it("then the existing reset flow sets a password and the link is used up", async () => {
      const { id, token } = await registered();
      await app.client().post("/api/auth/verify", { token, choice: "not_mine" });
      app.outbox.length = 0;
      expect((await app.client().post("/api/auth/forgot", { email: EMAIL })).status).toBe(200);
      await settle();
      const reset = await app.client().post("/api/auth/reset", { token: lastToken(/password/i), password: "the real owner 1" });
      expect(reset.status).toBe(200);
      expect(await canLogin("the real owner 1")).toBe(true);
      expect(verified(id)).toBe(true);
      expect((await app.client().post("/api/auth/verify/check", { token })).body.status).toBe("used");
    });

    it("a second click on the used link is answered kindly and changes nothing", async () => {
      const { token } = await registered();
      await app.client().post("/api/auth/verify", { token, choice: "not_mine" });
      const again = await app.client().post("/api/auth/verify", { token, choice: "password", password: PASSWORD });
      expect(again.status).toBe(200);
      expect(again.body.already).toBe(true);
    });
  });

  it("rejects a choice it does not know without using the link up", async () => {
    const { id, token } = await registered();
    const res = await app.client().post("/api/auth/verify", { token, choice: "yes" });
    expect(res.status).toBe(400);
    expect(verified(id)).toBe(false);
    expect((await app.client().post("/api/auth/verify/check", { token })).body.status).toBe("valid");
  });
});
