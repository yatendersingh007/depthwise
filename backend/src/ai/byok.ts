import Anthropic from "@anthropic-ai/sdk";
import type { DatabaseSync } from "node:sqlite";
import type { SecretBox } from "../security/secretBox.js";

/**
 * Bring your own key (BYOK): a signed-in user's own Anthropic API key, stored encrypted (table
 * ai_byok, migration 042) and used for analyst requests once the plan's credits are used up, or
 * always when the user turns that on. Such requests are billed by Anthropic to the user's own
 * account and spend no plan credits. The key is write-only: no response, log line or stream event
 * ever contains it, and error text is passed through `redactKeys` before it is stored or logged.
 */

/** Anthropic API keys: "sk-ant-" then the secret (e.g. "sk-ant-api03-..."). */
export const ANTHROPIC_KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;

/** Replaces anything shaped like an Anthropic key with a placeholder. */
export const redactKeys = (text: string): string => text.replace(/sk-ant-[A-Za-z0-9_-]*/g, "sk-ant-[redacted]");

/** What the account settings show: never the key itself. */
export interface ByokSummary {
  present: boolean;
  /** Last 4 characters of the key, for "••••abcd". */
  last4: string | null;
  addedAt: number | null;
  lastUsedAt: number | null;
  /** The last failure with this key (already user-facing and redacted); cleared by a successful answer. */
  lastError: string | null;
  lastErrorAt: number | null;
  /** Use the key even while plan credits remain. */
  alwaysUse: boolean;
}

interface ByokRow {
  user_id: string;
  key_enc: string;
  key_last4: string;
  always_use: number;
  created_at: number;
  last_used_at: number | null;
  last_error: string | null;
  last_error_at: number | null;
}

const EMPTY: ByokSummary = { present: false, last4: null, addedAt: null, lastUsedAt: null, lastError: null, lastErrorAt: null, alwaysUse: false };

const toSummary = (r: ByokRow | undefined): ByokSummary =>
  r
    ? {
        present: true,
        last4: r.key_last4,
        addedAt: r.created_at,
        lastUsedAt: r.last_used_at,
        lastError: r.last_error,
        lastErrorAt: r.last_error_at,
        alwaysUse: r.always_use === 1,
      }
    : EMPTY;

/** AAD for the stored key: ties the ciphertext to its user and purpose. */
const aad = (userId: string) => `${userId}|anthropic|byok`;

const MAX_ERROR_LENGTH = 300;
const UNREADABLE = "Your saved key can't be read on this server any more (its encryption secret changed). Add your key again.";

export function byokRepo(db: DatabaseSync, box: SecretBox | null) {
  const get = db.prepare("SELECT * FROM ai_byok WHERE user_id = ?");
  // Replacing a key keeps the "always use" choice but starts its history afresh.
  const upsert = db.prepare(
    `INSERT INTO ai_byok (user_id, key_enc, key_last4, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET key_enc = excluded.key_enc, key_last4 = excluded.key_last4,
       created_at = excluded.created_at, last_used_at = NULL, last_error = NULL, last_error_at = NULL`,
  );
  const del = db.prepare("DELETE FROM ai_byok WHERE user_id = ?");
  const setAlways = db.prepare("UPDATE ai_byok SET always_use = ? WHERE user_id = ?");
  const used = db.prepare("UPDATE ai_byok SET last_used_at = ?, last_error = NULL, last_error_at = NULL WHERE user_id = ?");
  const failed = db.prepare("UPDATE ai_byok SET last_error = ?, last_error_at = ? WHERE user_id = ?");

  const row = (userId: string) => get.get(userId) as ByokRow | undefined;

  const markFailed = (userId: string, message: string, now = Date.now()) => {
    failed.run(redactKeys(message).slice(0, MAX_ERROR_LENGTH), now, userId);
  };

  return {
    /** Whether keys can be stored and read (KEY_ENCRYPTION_SECRET is set). */
    available: box !== null,
    summary: (userId: string): ByokSummary => toSummary(row(userId)),
    /** Encrypts and stores the key (replacing any earlier one). Throws when encryption is not configured. */
    save(userId: string, key: string, now = Date.now()): ByokSummary {
      if (!box) throw new Error("Key encryption is not configured");
      upsert.run(userId, box.seal(key, aad(userId)), key.slice(-4), now);
      return toSummary(row(userId));
    },
    remove: (userId: string): boolean => del.run(userId).changes > 0,
    /** Returns false when the user has no key. */
    setAlwaysUse: (userId: string, on: boolean): boolean => setAlways.run(on ? 1 : 0, userId).changes > 0,
    /**
     * The decrypted key and the user's choice, or null when there is none or it can't be decrypted
     * (that failure is recorded, so the settings say to add the key again).
     */
    load(userId: string): { key: string; alwaysUse: boolean } | null {
      const r = row(userId);
      if (!r || !box) return null;
      try {
        return { key: box.open(r.key_enc, aad(userId)), alwaysUse: r.always_use === 1 };
      } catch {
        markFailed(userId, UNREADABLE);
        return null;
      }
    },
    markUsed(userId: string, now = Date.now()) {
      used.run(now, userId);
    },
    markFailed,
  };
}

export type ByokRepo = ReturnType<typeof byokRepo>;

// ---- Live key check ---------------------------------------------------------------------------

export type KeyCheck = { ok: true } | { ok: false; reason: "rejected" | "unverified"; message: string };
export type KeyChecker = (key: string) => Promise<KeyCheck>;

/**
 * Checks a key with one free request (GET /v1/models, first page of one) before it is saved:
 * 401/403 means Anthropic rejected it; anything else that fails means it could not be checked now.
 */
export const checkAnthropicKey: KeyChecker = async (key) => {
  const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 10_000 });
  try {
    await client.models.list({ limit: 1 });
    return { ok: true };
  } catch (err) {
    return keyCheckFailure(err);
  }
};

/** Maps an SDK failure of the key check to what the user is told. */
export function keyCheckFailure(err: unknown): Extract<KeyCheck, { ok: false }> {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { ok: false, reason: "rejected", message: `Anthropic rejected this key (HTTP ${err.status}). Check that you copied all of it and that it is active in the Anthropic Console.` };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return { ok: false, reason: "unverified", message: "Anthropic is rate-limiting this key right now (HTTP 429), so it couldn't be checked. Try again in a minute." };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { ok: false, reason: "unverified", message: "Couldn't reach Anthropic to check the key. Try again." };
  }
  if (err instanceof Anthropic.APIError) {
    return { ok: false, reason: "unverified", message: `Anthropic answered HTTP ${err.status ?? "error"} while checking the key. Try again shortly.` };
  }
  return { ok: false, reason: "unverified", message: "The key couldn't be checked. Try again." };
}

// ---- Failures of a chat request made with the user's key --------------------------------------

/**
 * A user-facing error for a chat request that failed on the user's own key. `record` is true when
 * the failure is about the key or its Anthropic account (it is then saved as the key's last error).
 * The server's key is never used instead.
 */
export function ownKeyFailure(err: unknown): { code: string; message: string; record: boolean } {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { code: "byok_rejected", message: `Anthropic rejected your API key (HTTP ${err.status}). Replace or remove it in Settings → AI.`, record: true };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return {
      code: "byok_rate_limited",
      message: "Anthropic is rate-limiting your API key, or its account is out of quota (HTTP 429). Check your usage at console.anthropic.com or try again later.",
      record: true,
    };
  }
  if (err instanceof Anthropic.BadRequestError) {
    return {
      code: "byok_bad_request",
      message: "Anthropic refused the request made with your key (HTTP 400). If your Anthropic credit balance is used up, add credit at console.anthropic.com.",
      record: true,
    };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { code: "byok_unreachable", message: "Couldn't reach Anthropic with your API key. Try again.", record: true };
  }
  if (err instanceof Anthropic.APIError) {
    return { code: "byok_error", message: `Anthropic returned an error for your API key (HTTP ${err.status ?? "error"}). Try again shortly.`, record: true };
  }
  return { code: "internal", message: "Something went wrong while answering.", record: false };
}
