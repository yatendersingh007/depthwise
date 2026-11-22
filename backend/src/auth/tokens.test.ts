import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { usersRepo } from "../db/repos/users.js";
import { authTokensRepo, hashToken, TOKEN_RE, TOKEN_TTL_MS } from "./tokens.js";

let db: DatabaseSync;
let userId: string;
let tokens: ReturnType<typeof authTokensRepo>;

beforeEach(() => {
  db = openDatabase(":memory:");
  userId = usersRepo(db).create({ email: "a@example.com", displayName: "A", passwordHash: "x" }).id;
  tokens = authTokensRepo(db);
});

const T0 = 1_800_000_000_000;

describe("auth tokens", () => {
  it("stores only the sha256 of a 256-bit token", () => {
    const t = tokens.issue(userId, "reset", "a@example.com", T0);
    expect(t).toMatch(TOKEN_RE);
    const rows = db.prepare("SELECT token_hash, expires_at FROM auth_tokens").all() as { token_hash: string; expires_at: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(hashToken(t));
    expect(rows[0].token_hash).not.toContain(t);
    expect(rows[0].expires_at).toBe(T0 + 30 * 60_000);
  });

  it("uses 30 minutes for reset and 24 hours for verify", () => {
    expect(TOKEN_TTL_MS.reset).toBe(30 * 60_000);
    expect(TOKEN_TTL_MS.verify).toBe(24 * 3600_000);
    const v = tokens.issue(userId, "verify", "a@example.com", T0);
    expect(tokens.inspect(v, "verify", T0 + 24 * 3600_000 - 1).status).toBe("valid");
    expect(tokens.inspect(v, "verify", T0 + 24 * 3600_000).status).toBe("expired");
  });

  it("is single-use", () => {
    const t = tokens.issue(userId, "reset", "a@example.com", T0);
    expect(tokens.consume(t, "reset", T0 + 1)).toEqual({ userId, email: "a@example.com" });
    expect(tokens.consume(t, "reset", T0 + 2)).toBeUndefined();
    expect(tokens.inspect(t, "reset", T0 + 3).status).toBe("used");
  });

  it("refuses expired tokens", () => {
    const t = tokens.issue(userId, "reset", "a@example.com", T0);
    expect(tokens.consume(t, "reset", T0 + TOKEN_TTL_MS.reset)).toBeUndefined();
    expect(tokens.inspect(t, "reset", T0 + TOKEN_TTL_MS.reset).status).toBe("expired");
  });

  it("keeps purposes apart", () => {
    const t = tokens.issue(userId, "verify", "a@example.com", T0);
    expect(tokens.consume(t, "reset", T0 + 1)).toBeUndefined();
    expect(tokens.inspect(t, "reset", T0 + 1).status).toBe("unknown");
    expect(tokens.consume(t, "verify", T0 + 1)?.userId).toBe(userId);
  });

  it("only the newest unused link of a purpose works", () => {
    const first = tokens.issue(userId, "reset", "a@example.com", T0);
    const second = tokens.issue(userId, "reset", "a@example.com", T0 + 1);
    expect(tokens.consume(first, "reset", T0 + 2)).toBeUndefined();
    expect(tokens.consume(second, "reset", T0 + 2)?.userId).toBe(userId);
  });

  it("rejects malformed tokens without a lookup and revokes all on request", () => {
    expect(tokens.consume("short", "reset")).toBeUndefined();
    expect(tokens.inspect("x".repeat(43) + "!", "reset").status).toBe("unknown");
    const t = tokens.issue(userId, "reset", "a@example.com");
    tokens.revokeAll(userId, "reset");
    expect(tokens.consume(t, "reset")).toBeUndefined();
  });

  it("sweeps expired rows when issuing and cascades with the user", () => {
    tokens.issue(userId, "verify", "a@example.com", T0);
    tokens.issue(userId, "reset", "a@example.com", T0 + TOKEN_TTL_MS.verify + 1);
    expect(db.prepare("SELECT count(*) AS n FROM auth_tokens").get()?.n).toBe(1);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    expect(db.prepare("SELECT count(*) AS n FROM auth_tokens").get()?.n).toBe(0);
  });
});
