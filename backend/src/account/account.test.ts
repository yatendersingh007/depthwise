import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
