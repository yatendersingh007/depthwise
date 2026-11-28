import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertService } from "../alerts/service.js";
import { startTestApp } from "../test/harness.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

const PASSWORD = "correct horse battery";

describe("account", () => {
  it("requires a session", async () => {
    const c = app.client();
    expect((await c.request("PATCH", "/api/account/profile", { displayName: "X" })).status).toBe(401);
  });

  it("renames the user and validates the name", async () => {
    const c = app.client();
    await c.register();
    expect((await c.request("PATCH", "/api/account/profile", { displayName: "   " })).status).toBe(400);
    const res = await c.request("PATCH", "/api/account/profile", { displayName: "  Night Owl " });
    expect(res.status).toBe(200);
    expect(res.body.user.displayName).toBe("Night Owl");
    expect(res.body.plan.id).toBe("free");
    expect((await c.get("/api/auth/me")).body.user.displayName).toBe("Night Owl");
  });

  it("changes the password with the current one and signs out other sessions", async () => {
    const a = app.client();
    await a.register();
    const b = app.client();
    await b.post("/api/auth/login", { email: "trader@example.com", password: PASSWORD });

    const wrong = await a.post("/api/account/password", { currentPassword: "nope nope", newPassword: "new password 1" });
    expect(wrong.status).toBe(401);
    expect((await a.post("/api/account/password", { currentPassword: PASSWORD, newPassword: "short" })).status).toBe(400);

    const ok = await a.post("/api/account/password", { currentPassword: PASSWORD, newPassword: "new password 1" });
    expect(ok.status).toBe(204);
    expect((await a.get("/api/auth/me")).body.user).not.toBeNull();
    expect((await b.get("/api/auth/me")).body.user).toBeNull();

    const relogin = await app.client().post("/api/auth/login", { email: "trader@example.com", password: "new password 1" });
    expect(relogin.status).toBe(200);
  });

  it("deletes the account and its synced state only with confirmation and password", async () => {
    const c = app.client();
    const reg = await c.register();
    expect((await c.put("/api/state/tradeview:watchlist", { value: ["BTCUSDT"], version: 0 })).status).toBe(200);
    const userId: string = reg.body.user.id;
    expect(app.ctx.repos.userState.list(userId)).toHaveLength(1);

    expect((await c.request("DELETE", "/api/account", { password: PASSWORD })).status).toBe(400);
    expect((await c.request("DELETE", "/api/account", { password: "wrong one", confirm: "DELETE" })).status).toBe(401);

    const res = await c.request("DELETE", "/api/account", { password: PASSWORD, confirm: "DELETE" });
    expect(res.status).toBe(204);
    expect((await c.get("/api/auth/me")).body.user).toBeNull();
    expect(app.ctx.repos.users.findById(userId)).toBeUndefined();
    expect(app.ctx.repos.userState.list(userId)).toHaveLength(0);
    expect((await app.client().post("/api/auth/login", { email: "trader@example.com", password: PASSWORD })).status).toBe(401);
  });
});

describe("password change signs out every session", () => {
  it("ends the session that made the change and issues a fresh one", async () => {
    const a = app.client();
    await a.register();
    const oldCookie = a.cookie;
    const b = app.client();
    await b.post("/api/auth/login", { email: "trader@example.com", password: PASSWORD });

    expect((await a.post("/api/account/password", { currentPassword: PASSWORD, newPassword: "new password 1" })).status).toBe(204);

    // The cookie that made the request no longer works, nor does any other session...
    const stale = app.client();
    stale.cookie = oldCookie;
    expect((await stale.get("/api/auth/me")).body.user).toBeNull();
    expect((await b.get("/api/auth/me")).body.user).toBeNull();
    // ...but the requester is handed a new one and stays signed in.
    expect(a.cookie).not.toBe("");
    expect(a.cookie).not.toBe(oldCookie);
    expect((await a.get("/api/auth/me")).body.user).not.toBeNull();
    expect(app.ctx.db.prepare("SELECT count(*) AS n FROM sessions").get()?.n).toBe(1);
  });
});

describe("accounts without a password need a recent sign-in", () => {
  /** A Google-only account: no password hash, one session issued `ageMs` ago. */
  async function googleOnly(ageMs: number) {
    const c = app.client();
    const reg = await c.register();
    const id: string = reg.body.user.id;
    app.ctx.db.prepare("UPDATE users SET password_hash = NULL, google_sub = 'g-1' WHERE id = ?").run(id);
    app.ctx.db.prepare("UPDATE sessions SET created_at = ? WHERE user_id = ?").run(Date.now() - ageMs, id);
    return { c, id };
  }
  const hash = (id: string) => (app.ctx.db.prepare("SELECT password_hash AS h FROM users WHERE id = ?").get(id) as { h: string | null }).h;
  const MINUTE = 60_000;

  it("sets a first password in a session issued under 10 minutes ago", async () => {
    const { c, id } = await googleOnly(9 * MINUTE);
    expect((await c.post("/api/account/password", { newPassword: "first password 1" })).status).toBe(204);
    expect(hash(id)).not.toBeNull();
  });

  it("refuses a first password from an older session with 403 reauth_required and writes nothing", async () => {
    const { c, id } = await googleOnly(11 * MINUTE);
    const res = await c.post("/api/account/password", { newPassword: "first password 1" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("reauth_required");
    expect(res.body.error).toMatch(/Google/);
    expect(res.body.error).not.toMatch(/[\u2013\u2014]/);
    expect(hash(id)).toBeNull();
    expect((await c.get("/api/auth/me")).body.user).not.toBeNull();
  });

  it("refuses deleting the account from an older session, and deletes it from a recent one", async () => {
    const old = await googleOnly(11 * MINUTE);
    const refused = await old.c.request("DELETE", "/api/account", { confirm: "DELETE" });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("reauth_required");
    expect(app.ctx.repos.users.findById(old.id)).toBeDefined();
    app.ctx.db.prepare("UPDATE sessions SET created_at = ? WHERE user_id = ?").run(Date.now() - MINUTE, old.id);
    expect((await old.c.request("DELETE", "/api/account", { confirm: "DELETE" })).status).toBe(204);
    expect(app.ctx.repos.users.findById(old.id)).toBeUndefined();
  });

  it("does not ask accounts that have a password for a recent sign-in (they prove it with the password)", async () => {
    const c = app.client();
    await c.register();
    app.ctx.db.prepare("UPDATE sessions SET created_at = ?").run(Date.now() - 60 * MINUTE);
    expect((await c.post("/api/account/password", { currentPassword: PASSWORD, newPassword: "new password 1" })).status).toBe(204);
  });
});

describe("deleting the account disarms its engine alerts", () => {
  const alert = { name: "BTC", symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 1 }] };

  it("removes every alert of the user from the running engine before the rows go", async () => {
    const c = app.client();
    await c.register();
    const ids = [(await c.post("/api/alerts", alert)).body.alert.id, (await c.post("/api/alerts", { ...alert, name: "ETH" })).body.alert.id];
    const other = app.client();
    await other.register("other@example.com");
    const keep = (await other.post("/api/alerts", alert)).body.alert.id;
    const remove = vi.spyOn(alertService(app.ctx).engine, "remove");

    expect((await c.request("DELETE", "/api/account", { password: PASSWORD, confirm: "DELETE" })).status).toBe(204);

    expect(remove.mock.calls.map((x) => x[0]).sort()).toEqual([...ids].sort());
    expect(remove).not.toHaveBeenCalledWith(keep);
  });
});
