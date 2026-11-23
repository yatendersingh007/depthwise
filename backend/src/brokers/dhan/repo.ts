import type { DatabaseSync } from "node:sqlite";
import type { SecretBox } from "../../security/secretBox.js";
import type { DhanCredential } from "./session.js";

/**
 * Users' saved Dhan logins (table broker_dhan, migration 046), encrypted with the shared secretBox
 * (KEY_ENCRYPTION_SECRET). The AAD ties each ciphertext to its user, mode and client ID, the way
 * ai/byok.ts and execution/ bind theirs.
 */

interface Row {
  user_id: string;
  mode: "totp" | "token";
  client_id: string;
  secret_enc: string;
  token_enc: string | null;
  token_expires_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface SavedDhanLogin {
  mode: "totp" | "token";
  clientId: string;
  savedAt: number;
  /** Changes whenever the login is saved again (not when its cached token is renewed). */
  version: number;
}

export type DhanSecretInput = { mode: "totp"; clientId: string; pin: string; totpSecret: string } | { mode: "token"; clientId: string; accessToken: string; tokenExpiresAt: number | null };

const aad = (userId: string, mode: string, clientId: string) => `${userId}|dhan|${mode}|${clientId}`;

export const UNREADABLE = "Your saved Dhan login can't be read on this server any more (its encryption secret changed). Connect your account again.";

export function dhanRepo(db: DatabaseSync, box: SecretBox | null) {
  const get = db.prepare("SELECT * FROM broker_dhan WHERE user_id = ?");
  const upsert = db.prepare(
    `INSERT INTO broker_dhan (user_id, mode, client_id, secret_enc, token_enc, token_expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET mode = excluded.mode, client_id = excluded.client_id, secret_enc = excluded.secret_enc,
       token_enc = NULL, token_expires_at = excluded.token_expires_at, created_at = excluded.created_at, updated_at = excluded.updated_at`,
  );
  const setToken = db.prepare("UPDATE broker_dhan SET token_enc = ?, token_expires_at = ?, updated_at = ? WHERE user_id = ? AND mode = 'totp' AND client_id = ?");
  const del = db.prepare("DELETE FROM broker_dhan WHERE user_id = ?");

  const row = (userId: string) => get.get(userId) as Row | undefined;

  return {
    /** Whether logins can be stored (KEY_ENCRYPTION_SECRET is set). */
    available: box !== null,

    saved(userId: string): SavedDhanLogin | null {
      const r = row(userId);
      return r ? { mode: r.mode, clientId: r.client_id, savedAt: r.created_at, version: r.created_at } : null;
    },

    /**
     * The decrypted login with its cached token, or null when none is saved. Throws Error(UNREADABLE)
     * when the ciphertext no longer opens (secret changed or row tampered with).
     */
    load(userId: string): { cred: DhanCredential; savedToken: { token: string; expiresAt: number } | null; version: number } | null {
      const r = row(userId);
      if (!r) return null;
      if (!box) throw new Error(UNREADABLE);
      let secret: Record<string, unknown>;
      try {
        secret = JSON.parse(box.open(r.secret_enc, aad(userId, r.mode, r.client_id))) as Record<string, unknown>;
      } catch {
        throw new Error(UNREADABLE);
      }
      const s = (k: string) => (typeof secret[k] === "string" ? (secret[k] as string) : undefined);
      const cred: DhanCredential =
        r.mode === "totp"
          ? { key: `user:${userId}`, mode: "totp", clientId: r.client_id, pin: s("pin"), totpSecret: s("totpSecret") }
          : { key: `user:${userId}`, mode: "token", clientId: r.client_id, accessToken: s("accessToken"), tokenExpiresAt: r.token_expires_at };
      let savedToken: { token: string; expiresAt: number } | null = null;
      if (r.mode === "totp" && r.token_enc && r.token_expires_at) {
        try {
          savedToken = { token: box.open(r.token_enc, `${aad(userId, r.mode, r.client_id)}|token`), expiresAt: r.token_expires_at };
        } catch {
          savedToken = null;
        }
      }
      return { cred, savedToken, version: r.created_at };
    },

    save(userId: string, input: DhanSecretInput, now = Date.now()) {
      if (!box) throw new Error("Encryption is not configured");
      const secret = input.mode === "totp" ? { pin: input.pin, totpSecret: input.totpSecret } : { accessToken: input.accessToken };
      const sealed = box.seal(JSON.stringify(secret), aad(userId, input.mode, input.clientId));
      upsert.run(userId, input.mode, input.clientId, sealed, input.mode === "token" ? input.tokenExpiresAt : null, now, now);
    },

    /** Keeps the token of a fresh automatic login (encrypted), so a restart reuses it. */
    saveToken(userId: string, clientId: string, token: { token: string; expiresAt: number }, now = Date.now()) {
      if (!box) return;
      setToken.run(box.seal(token.token, `${aad(userId, "totp", clientId)}|token`), token.expiresAt, now, userId, clientId);
    },

    remove(userId: string): boolean {
      return Number(del.run(userId).changes) > 0;
    },
  };
}

export type DhanRepo = ReturnType<typeof dhanRepo>;
