import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** What a mailed link is for, and how long it works. */
export type TokenPurpose = "reset" | "verify";

export const TOKEN_TTL_MS: Record<TokenPurpose, number> = {
  reset: 30 * 60_000,
  verify: 24 * 3600_000,
};

/** 32 random bytes as base64url: 43 characters. Anything else is rejected before touching the database. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export interface TokenClaim {
  userId: string;
  email: string;
}

export type TokenStatus = "valid" | "used" | "expired" | "unknown";

interface Row {
  user_id: string;
  email: string;
  expires_at: number;
  used_at: number | null;
}

/** Single-use, hashed, expiring tokens for reset and confirmation links (table `auth_tokens`). */
export function authTokensRepo(db: DatabaseSync) {
  const insert = db.prepare(
    "INSERT INTO auth_tokens (token_hash, user_id, purpose, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const dropUnused = db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL");
  const dropExpired = db.prepare("DELETE FROM auth_tokens WHERE expires_at <= ?");
  const byHash = db.prepare("SELECT user_id, email, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?");
  const take = db.prepare(
    `UPDATE auth_tokens SET used_at = ?
     WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?
     RETURNING user_id, email`,
  );

  return {
    /**
     * A new token for `userId`, returned once in plain text (only its hash is stored). Earlier
     * unused tokens for the same purpose stop working, so only the newest link counts.
     */
    issue(userId: string, purpose: TokenPurpose, email: string, now = Date.now()): string {
      const token = randomBytes(32).toString("base64url");
      dropExpired.run(now);
      dropUnused.run(userId, purpose);
      insert.run(hashToken(token), userId, purpose, email, now, now + TOKEN_TTL_MS[purpose]);
      return token;
    },
    /** Marks the token used and returns whom it was for; undefined if unknown, expired, already used or malformed. */
    consume(token: string, purpose: TokenPurpose, now = Date.now()): TokenClaim | undefined {
      if (!TOKEN_RE.test(token)) return undefined;
      const row = take.get(now, hashToken(token), purpose, now) as { user_id: string; email: string } | undefined;
      return row && { userId: row.user_id, email: row.email };
    },
    /** The token's state without using it (for a page that wants to say "expired" before asking for input). */
    inspect(token: string, purpose: TokenPurpose, now = Date.now()): { status: TokenStatus; claim?: TokenClaim } {
      if (!TOKEN_RE.test(token)) return { status: "unknown" };
      const row = byHash.get(hashToken(token), purpose) as Row | undefined;
      if (!row) return { status: "unknown" };
      const claim = { userId: row.user_id, email: row.email };
      if (row.used_at !== null) return { status: "used", claim };
      if (row.expires_at <= now) return { status: "expired", claim };
      return { status: "valid", claim };
    },
    /**
     * Voids every unused token of `purpose` for the user (after a reset, a password change or once
     * the email is confirmed). Used ones stay until they expire so a second click reads "already used".
     */
    revokeAll: (userId: string, purpose: TokenPurpose) => void dropUnused.run(userId, purpose),
  };
}

export type AuthTokensRepo = ReturnType<typeof authTokensRepo>;
