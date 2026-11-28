import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emailConfirmToken } from "../alerts/emailConfirm.js";
import { alertService } from "../alerts/service.js";
import { linkTelegramChat, startTestApp, type TestClient } from "../test/harness.js";
import { findOrCreate } from "./google.js";

/**
 * Security S1: whoever proves an email owns the account, and nothing set before that proof
 * (password, sessions, alert destinations, AI keys) survives it.
 */
let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

const EMAIL = "victim@example.com";
const ATTACKER_PASSWORD = "attacker password 1";
const google = (over: object = {}) => ({ sub: "google-1", email: EMAIL, email_verified: true, name: "Victim", ...over });
const settle = () => new Promise((r) => setTimeout(r, 20));
const count = (table: string, userId: string) =>
  (app.ctx.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`).get(userId) as { n: number }).n;

/** The token in the newest mail to the victim whose subject matches. */
function lastToken(subject: RegExp): string {
  const mail = [...app.outbox].reverse().find((m) => m.to === EMAIL && subject.test(m.subject));
  const match = mail && /#token=([A-Za-z0-9_-]+)/.exec(mail.text);
  if (!match) throw new Error("no link mailed");
  return match[1];
}

/** An attacker registers the victim's address with a password, then plants delivery and AI settings. */
async function squat(): Promise<{ attacker: TestClient; id: string }> {
  const attacker = app.client();
  const reg = await attacker.register(EMAIL, ATTACKER_PASSWORD);
  expect(reg.status).toBe(201);
  const id: string = reg.body.user.id;
  const push = await attacker.post("/api/alerts/push", {
    endpoint: "https://fcm.googleapis.com/fcm/send/attacker-device",
    keys: { p256dh: "attacker-p256dh", auth: "attacker-auth" },
  });
  expect(push.status).toBe(204);
  expect((await attacker.put("/api/alerts/channels", { email: "evil@example.com" })).status).toBe(200);
  await linkTelegramChat(app.ctx, id, 424242);
  expect((await attacker.get("/api/alerts/channels")).body.config.telegramChatId).toBe("424242");
  expect(
    (await attacker.post("/api/alerts", { name: "x", symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 1 }] })).status,
  ).toBe(201);
  app.ctx.db
    .prepare("INSERT INTO ai_byok_keys (user_id, provider, label, key_enc, key_last4, active, created_at) VALUES (?, 'openai', 'Evil', 'x', 'abcd', 1, ?)")
    .run(id, Date.now());
  app.ctx.db.prepare("INSERT INTO ai_byok_prefs (user_id, always_use) VALUES (?, 1)").run(id);
  // A pending Telegram link code the squatter holds (made straight on the service: the route refuses unverified accounts).
  expect("code" in alertService(app.ctx).telegram.links.create(id)).toBe(true);
  expect(count("telegram_link_codes", id)).toBe(1);
  expect(count("alert_push_subscriptions", id)).toBe(1);
  expect(count("alert_channels", id)).toBe(1);
  expect(count("alerts", id)).toBe(1);
  return { attacker, id };
}

/** Nothing the squatter planted remains for `id`. */
function expectNothingPlanted(id: string) {
  expect(count("alert_push_subscriptions", id)).toBe(0);
  expect(count("alert_channels", id)).toBe(0);
  expect(count("alerts", id)).toBe(0);
  expect(count("ai_byok_keys", id)).toBe(0);
  expect(count("ai_byok_prefs", id)).toBe(0);
  expect(count("telegram_link_codes", id)).toBe(0);
}

describe("confirming the emailed link", () => {
  async function pendingLink() {
    const { attacker, id } = await squat();
    await settle();
    return { attacker, id, token: lastToken(/confirm/i) };
  }

  it("by someone who says they did not create the account drops the squatter's password and sessions", async () => {
    const { attacker, id, token } = await pendingLink();
    const res = await app.client().post("/api/auth/verify", { token, choice: "not_mine" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ verified: true, passwordCleared: true });
    expect(app.ctx.repos.users.findById(id)?.emailVerified).toBe(true);
    expect((await attacker.get("/api/auth/me")).body.user).toBeNull();
    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: ATTACKER_PASSWORD })).status).toBe(401);
    expectNothingPlanted(id);
  });

  it("keeps the password and sessions when the person who registered confirms in their own session", async () => {
    const owner = app.client();
    await owner.register(EMAIL, "owner password 1");
    await settle();
    const token = lastToken(/confirm/i);
    const res = await owner.post("/api/auth/verify", { token });
    expect(res.status).toBe(200);
    expect(res.body.passwordCleared).toBeUndefined();
    expect((await owner.get("/api/auth/me")).body.user.emailVerified).toBe(true);
    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: "owner password 1" })).status).toBe(200);
  });

  it("an alert-email confirmation of the account address leaves the password and sessions alone (S1c)", async () => {
    const { attacker, id } = await squat();
    const sessions = () => count("sessions", id);
    const before = sessions();
    expect(before).toBeGreaterThan(0);
    // The attacker queues a confirmation for the victim's own address, so the mail goes to the victim.
    await attacker.put("/api/alerts/channels", { email: EMAIL });
    const link = `/api/alerts/channels/email/confirm?token=${encodeURIComponent(emailConfirmToken(app.ctx.auth.jwtSecret, id, EMAIL))}`;
    const res = await fetch(app.base + link);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain(EMAIL);
    expect(page).not.toMatch(/password/i);
    // The address is confirmed as an alert destination and nothing else changes.
    expect(app.ctx.repos.users.findById(id)?.emailVerified).toBe(false);
    expect(app.ctx.db.prepare("SELECT email, email_pending FROM alert_channels WHERE user_id = ?").get(id)).toEqual({ email: EMAIL, email_pending: null });
    expect(sessions()).toBe(before);
    expect((await attacker.get("/api/auth/me")).body.user).not.toBeNull();
    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: ATTACKER_PASSWORD })).status).toBe(200);
    expect(count("alerts", id)).toBe(1);
    expect(count("alert_push_subscriptions", id)).toBe(1);
  });

  it("by someone who is not signed in as the account does nothing until they choose (the squatter's password stays until then)", async () => {
    const { attacker, id, token } = await pendingLink();
    const res = await app.client().post("/api/auth/verify", { token });
    expect(res.status).toBe(409);
    expect(app.ctx.repos.users.findById(id)?.emailVerified).toBe(false);
    expect((await attacker.get("/api/auth/me")).body.user).not.toBeNull();
    expect(count("alerts", id)).toBe(1);
  });

  it("entering the squatter's password does not wipe what they planted (the confirmer proved they are the registrant)", async () => {
    const { attacker, id, token } = await pendingLink();
    const res = await app.client().post("/api/auth/verify", { token, choice: "password", password: ATTACKER_PASSWORD });
    expect(res.status).toBe(200);
    expect((await attacker.get("/api/auth/me")).body.user).not.toBeNull();
    expect(count("alerts", id)).toBe(1);
  });

  it("then signing in with Google leaves no way in for the squatter", async () => {
    const { attacker, id, token } = await pendingLink();
    await app.client().post("/api/auth/verify", { token, choice: "not_mine" });
    expect(findOrCreate(app.ctx, google()).id).toBe(id);
    expect((await app.client().post("/api/auth/login", { email: EMAIL, password: ATTACKER_PASSWORD })).status).toBe(401);
    expect((await attacker.get("/api/auth/me")).body.user).toBeNull();
  });
});

describe("claiming an unconfirmed account", () => {
  it("through Google wipes push subscriptions, Telegram, alert email, BYOK keys and pending alerts", async () => {
    const { id } = await squat();
    expect(findOrCreate(app.ctx, google()).id).toBe(id);
    expectNothingPlanted(id);
  });

  it("through a password reset wipes the same things and the old sessions", async () => {
    const { attacker, id } = await squat();
    await app.client().post("/api/auth/forgot", { email: EMAIL });
    await settle();
    const res = await app.client().post("/api/auth/reset", { token: lastToken(/password/i), password: "the real owner" });
    expect(res.status).toBe(200);
    expect(app.ctx.repos.users.findById(id)?.emailVerified).toBe(true);
    expect((await attacker.get("/api/auth/me")).body.user).toBeNull();
    expectNothingPlanted(id);
  });

  it("does not touch the settings of an account that already proved its email", async () => {
    const { id } = await squat();
    app.ctx.repos.users.markEmailVerified(id);
    findOrCreate(app.ctx, google());
    expect(count("alert_push_subscriptions", id)).toBe(1);
    expect(count("alerts", id)).toBe(1);
  });

  it("disarms the wiped alerts in the running engine", async () => {
    const { alertService } = await import("../alerts/service.js");
    const { vi } = await import("vitest");
    const remove = vi.spyOn(alertService(app.ctx).engine, "remove");
    const { id } = await squat();
    const alertId = (app.ctx.db.prepare("SELECT id FROM alerts WHERE user_id = ?").get(id) as { id: string }).id;
    findOrCreate(app.ctx, google());
    expect(remove).toHaveBeenCalledWith(alertId);
  });
});

describe("a pending Telegram link code (SEC2)", () => {
  /** A verified owner with a live link code, as the route would have made it. */
  async function ownerWithCode() {
    const owner = app.client();
    const reg = await owner.register(EMAIL, "owner password 1");
    const id: string = reg.body.user.id;
    app.ctx.repos.users.markEmailVerified(id);
    expect("code" in alertService(app.ctx).telegram.links.create(id)).toBe(true);
    expect(count("telegram_link_codes", id)).toBe(1);
    return { owner, id };
  }

  it("is dropped when the password is changed in settings", async () => {
    const { owner, id } = await ownerWithCode();
    const res = await owner.post("/api/account/password", { currentPassword: "owner password 1", newPassword: "a brand new password" });
    expect(res.status).toBe(204);
    expect(count("telegram_link_codes", id)).toBe(0);
  });

  it("is dropped when the password is reset from the emailed link", async () => {
    const { id } = await ownerWithCode();
    await app.client().post("/api/auth/forgot", { email: EMAIL });
    await settle();
    const res = await app.client().post("/api/auth/reset", { token: lastToken(/password/i), password: "the real owner" });
    expect(res.status).toBe(200);
    expect(count("telegram_link_codes", id)).toBe(0);
  });
});
