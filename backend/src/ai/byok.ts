import Anthropic from "@anthropic-ai/sdk";
import type { DatabaseSync } from "node:sqlite";
import type { SecretBox } from "../security/secretBox.js";
import { TransportError, type HttpTransport } from "./providers/netGuard.js";
import { listModels, pingModel, ProviderHttpError, type ModelInfo } from "./providers/openaiCompat.js";
import type { ProviderKind } from "./providers/presets.js";
import { redactKeys } from "./providers/redact.js";

export { redactKeys };

/**
 * Bring your own key (BYOK): a signed-in user's own API key for an AI provider (Anthropic, an
 * OpenAI-compatible preset such as OpenRouter or Groq, or a custom OpenAI-compatible base URL),
 * stored encrypted (table ai_byok_keys, migration 044) and used for analyst requests once the account's
 * one free request is used, or always when the user turns that on. Such requests are billed by the
 * provider to the user's own account. A user may keep a key per provider;
 * one is active. Keys are write-only: no response, log line or stream event ever contains one, and
 * error text is passed through `redactKeys` before it is stored, logged or streamed.
 */

/** Anthropic API keys: "sk-ant-" then the secret (e.g. "sk-ant-api03-..."). */
export const ANTHROPIC_KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;
/** Other providers' keys: 8 to 512 printable characters without spaces. */
export const GENERIC_KEY_RE = /^[\x21-\x7e]{8,512}$/;
/** Model ids as providers write them ("gpt-4.1", "anthropic/claude-sonnet-4.5", "llama3:70b"). */
export const MODEL_ID_RE = /^[\w.:/@+-]{1,200}$/;

/** One saved key as the settings page sees it: never the key itself. */
export interface SavedKeySummary {
  provider: string;
  label: string;
  /** Custom provider only. */
  baseUrl: string | null;
  /** The user's chosen model; null = the server's model (Anthropic only; its id is never sent). */
  model: string | null;
  /** The user's reasoning effort for this key; null = the provider's default (Anthropic: the analyst's). */
  effort: string | null;
  last4: string;
  addedAt: number;
  lastUsedAt: number | null;
  /** The last failure with this key (already user-facing and redacted); cleared by a successful answer. */
  lastError: string | null;
  lastErrorAt: number | null;
  active: boolean;
}

/** What the account settings show. The flat fields describe the active key (kept for older clients). */
export interface ByokSummary {
  present: boolean;
  last4: string | null;
  addedAt: number | null;
  lastUsedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  /** Use the active key even while the account still has its free request. */
  alwaysUse: boolean;
  /** The active provider's id and label. */
  provider: string | null;
  providerLabel: string | null;
  model: string | null;
  effort: string | null;
  saved: SavedKeySummary[];
}

interface KeyRow {
  user_id: string;
  provider: string;
  base_url: string | null;
  model: string | null;
  effort: string | null;
  label: string;
  key_enc: string;
  key_last4: string;
  active: number;
  created_at: number;
  last_used_at: number | null;
  last_error: string | null;
  last_error_at: number | null;
}

/** A decrypted key ready for a request. */
export interface LoadedKey {
  provider: string;
  label: string;
  baseUrl: string | null;
  model: string | null;
  effort: string | null;
  key: string;
  alwaysUse: boolean;
}

export interface SaveInput {
  provider: string;
  label: string;
  baseUrl: string | null;
  model: string | null;
  effort?: string | null;
  key: string;
}

/** A change to a saved key's choices; fields left out keep their value. */
export interface ChoiceInput {
  model?: string | null;
  effort?: string | null;
}

const toSaved = (r: KeyRow): SavedKeySummary => ({
  provider: r.provider,
  label: r.label,
  baseUrl: r.base_url,
  model: r.model,
  effort: r.effort ?? null,
  last4: r.key_last4,
  addedAt: r.created_at,
  lastUsedAt: r.last_used_at,
  lastError: r.last_error,
  lastErrorAt: r.last_error_at,
  active: r.active === 1,
});

/**
 * AAD for a stored key: ties the ciphertext to its user, provider and (custom only) base URL, so a row
 * copied to another user, or a base URL edited in the database, fails to decrypt. Anthropic keys keep
 * the AAD of migration 042, so keys saved before 044 still open.
 */
const aad = (userId: string, provider: string, baseUrl: string | null) => `${userId}|${provider}|byok${baseUrl ? `|${baseUrl}` : ""}`;

const MAX_ERROR_LENGTH = 300;
const UNREADABLE = "Your saved key can't be read on this server any more (its encryption secret changed). Add your key again.";

export function byokRepo(db: DatabaseSync, box: SecretBox | null) {
  const all = db.prepare("SELECT * FROM ai_byok_keys WHERE user_id = ? ORDER BY active DESC, created_at DESC");
  const one = db.prepare("SELECT * FROM ai_byok_keys WHERE user_id = ? AND provider = ?");
  const activeRow = db.prepare("SELECT * FROM ai_byok_keys WHERE user_id = ? AND active = 1");
  const prefs = db.prepare("SELECT always_use FROM ai_byok_prefs WHERE user_id = ?");
  const setPrefs = db.prepare("INSERT INTO ai_byok_prefs (user_id, always_use) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET always_use = excluded.always_use");
  const delPrefs = db.prepare("DELETE FROM ai_byok_prefs WHERE user_id = ?");
  const deactivate = db.prepare("UPDATE ai_byok_keys SET active = 0 WHERE user_id = ? AND active = 1");
  const activate = db.prepare("UPDATE ai_byok_keys SET active = 1 WHERE user_id = ? AND provider = ?");
  // Replacing a key starts its history afresh.
  const upsert = db.prepare(
    `INSERT INTO ai_byok_keys (user_id, provider, base_url, model, effort, label, key_enc, key_last4, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT (user_id, provider) DO UPDATE SET base_url = excluded.base_url, model = excluded.model, effort = excluded.effort, label = excluded.label,
       key_enc = excluded.key_enc, key_last4 = excluded.key_last4, active = 1, created_at = excluded.created_at,
       last_used_at = NULL, last_error = NULL, last_error_at = NULL`,
  );
  const setModel = db.prepare("UPDATE ai_byok_keys SET model = ?, last_error = NULL, last_error_at = NULL WHERE user_id = ? AND provider = ?");
  const setEffort = db.prepare("UPDATE ai_byok_keys SET effort = ? WHERE user_id = ? AND provider = ?");
  const delOne = db.prepare("DELETE FROM ai_byok_keys WHERE user_id = ? AND provider = ?");
  const delAll = db.prepare("DELETE FROM ai_byok_keys WHERE user_id = ?");
  const newest = db.prepare("SELECT provider FROM ai_byok_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 1");
  const used = db.prepare("UPDATE ai_byok_keys SET last_used_at = ?, last_error = NULL, last_error_at = NULL WHERE user_id = ? AND provider = ?");
  const failed = db.prepare("UPDATE ai_byok_keys SET last_error = ?, last_error_at = ? WHERE user_id = ? AND provider = ?");

  const tx = <T>(fn: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };
  const makeActive = (userId: string, provider: string) => {
    deactivate.run(userId);
    return activate.run(userId, provider).changes > 0;
  };
  const alwaysUse = (userId: string) => (prefs.get(userId) as { always_use: number } | undefined)?.always_use === 1;
  const rows = (userId: string) => all.all(userId) as unknown as KeyRow[];
  const loaded = (userId: string, r: KeyRow, key: string): LoadedKey => ({
    provider: r.provider,
    label: r.label,
    baseUrl: r.base_url,
    model: r.model,
    effort: r.effort ?? null,
    key,
    alwaysUse: alwaysUse(userId),
  });

  const summary = (userId: string): ByokSummary => {
    const saved = rows(userId).map(toSaved);
    const active = saved.find((s) => s.active) ?? null;
    return {
      present: active !== null,
      last4: active?.last4 ?? null,
      addedAt: active?.addedAt ?? null,
      lastUsedAt: active?.lastUsedAt ?? null,
      lastError: active?.lastError ?? null,
      lastErrorAt: active?.lastErrorAt ?? null,
      alwaysUse: saved.length > 0 && alwaysUse(userId),
      provider: active?.provider ?? null,
      providerLabel: active?.label ?? null,
      model: active?.model ?? null,
      effort: active?.effort ?? null,
      saved,
    };
  };

  const markFailed = (userId: string, provider: string, message: string, now = Date.now(), ...keys: string[]) => {
    failed.run(redactKeys(message, ...keys).slice(0, MAX_ERROR_LENGTH), now, userId, provider);
  };

  const open = (userId: string, r: KeyRow): string | null => {
    if (!box) return null;
    try {
      return box.open(r.key_enc, aad(userId, r.provider, r.base_url));
    } catch {
      markFailed(userId, r.provider, UNREADABLE);
      return null;
    }
  };

  return {
    /** Whether keys can be stored and read (KEY_ENCRYPTION_SECRET is set). */
    available: box !== null,
    summary,
    /** Encrypts and stores the key for its provider (replacing an earlier one) and makes it active. */
    save(userId: string, input: SaveInput, now = Date.now()): ByokSummary {
      if (!box) throw new Error("Key encryption is not configured");
      const sealed = box.seal(input.key, aad(userId, input.provider, input.baseUrl));
      tx(() => {
        deactivate.run(userId);
        upsert.run(userId, input.provider, input.baseUrl, input.model, input.effort ?? null, input.label, sealed, input.key.slice(-4), now);
      });
      return summary(userId);
    },
    /** Changes a saved key's model and makes it active; false when that provider has no saved key. */
    setModel(userId: string, provider: string, model: string | null): boolean {
      return tx(() => setModel.run(model, userId, provider).changes > 0 && makeActive(userId, provider));
    },
    /**
     * Changes a saved key's model and/or effort (fields left out stay), without touching the key or
     * which key is active; false when that provider has no saved key.
     */
    setChoice(userId: string, provider: string, choice: ChoiceInput): boolean {
      if (!one.get(userId, provider)) return false;
      tx(() => {
        if (choice.model !== undefined) setModel.run(choice.model, userId, provider);
        if (choice.effort !== undefined) setEffort.run(choice.effort, userId, provider);
      });
      return true;
    },
    /** Makes a saved key the active one; false when there is none for that provider. */
    activate(userId: string, provider: string): boolean {
      if (!one.get(userId, provider)) return false;
      return tx(() => makeActive(userId, provider));
    },
    /**
     * Removes one provider's key (or all of them). When the active key goes, the most recently added
     * remaining one becomes active.
     */
    remove(userId: string, provider?: string): boolean {
      return tx(() => {
        if (!provider) {
          delPrefs.run(userId);
          return delAll.run(userId).changes > 0;
        }
        const wasActive = (one.get(userId, provider) as KeyRow | undefined)?.active === 1;
        const removed = delOne.run(userId, provider).changes > 0;
        const next = newest.get(userId) as { provider: string } | undefined;
        if (!next) delPrefs.run(userId);
        else if (wasActive) makeActive(userId, next.provider);
        return removed;
      });
    },
    /** Returns false when the user has no saved key. */
    setAlwaysUse(userId: string, on: boolean): boolean {
      if (rows(userId).length === 0) return false;
      setPrefs.run(userId, on ? 1 : 0);
      return true;
    },
    /** The saved row for one provider (no key), or null. */
    saved(userId: string, provider: string): SavedKeySummary | null {
      const r = one.get(userId, provider) as KeyRow | undefined;
      return r ? toSaved(r) : null;
    },
    /**
     * The active key, decrypted, with the user's choice; null when there is none or it can't be
     * decrypted (that failure is recorded, so the settings say to add the key again).
     */
    load(userId: string): LoadedKey | null {
      const r = activeRow.get(userId) as KeyRow | undefined;
      if (!r) return null;
      const key = open(userId, r);
      return key === null ? null : loaded(userId, r, key);
    },
    /** One provider's saved key, decrypted (for "Test connection" on a saved key). */
    loadProvider(userId: string, provider: string): LoadedKey | null {
      const r = one.get(userId, provider) as KeyRow | undefined;
      if (!r) return null;
      const key = open(userId, r);
      return key === null ? null : loaded(userId, r, key);
    },
    markUsed(userId: string, provider: string, now = Date.now()) {
      used.run(now, userId, provider);
    },
    markFailed,
  };
}

export type ByokRepo = ReturnType<typeof byokRepo>;

// ---- Live key check ---------------------------------------------------------------------------

/** What a key check needs: the provider's adapter kind and, for OpenAI-compatible ones, where to ask. */
export type KeyTarget =
  | { kind: "anthropic"; label: string; key: string }
  | {
      kind: Exclude<ProviderKind, "anthropic">;
      label: string;
      key: string;
      baseUrl: string;
      headers?: Record<string, string>;
      /** Needed when the provider has no models endpoint (checked with a 1-token completion). */
      model?: string | null;
      maxTokensParam?: "max_tokens" | "max_completion_tokens";
    };

/** `models` is the key's model list when the provider has one (null otherwise). */
export type KeyCheck =
  | { ok: true; models: string[] | null; info?: Record<string, ModelInfo> }
  | { ok: false; reason: "rejected" | "unverified" | "needs_model"; message: string };
export type KeyChecker = (target: KeyTarget) => Promise<KeyCheck>;

const MAX_ANTHROPIC_MODELS = 100;

/**
 * Checks an Anthropic key with one free request (GET /v1/models) before it is saved: 401/403 means
 * Anthropic rejected it; anything else that fails means it could not be checked now.
 */
export async function checkAnthropicKey(key: string): Promise<KeyCheck> {
  const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 10_000 });
  try {
    const page = await client.models.list({ limit: MAX_ANTHROPIC_MODELS });
    return { ok: true, models: page.data.map((m) => m.id).filter((id) => MODEL_ID_RE.test(id)) };
  } catch (err) {
    return keyCheckFailure(err);
  }
}

/**
 * The default checker. OpenAI-compatible: GET {base}/models validates the key and lists models; when
 * the provider has no models endpoint, a 1-token completion with the typed model checks both.
 */
export function createKeyChecker(transport: HttpTransport): KeyChecker {
  return async (target) => {
    if (target.kind === "anthropic") return checkAnthropicKey(target.key);
    const t = { label: target.label, baseUrl: target.baseUrl, apiKey: target.key, headers: target.headers, maxTokensParam: target.maxTokensParam };
    try {
      const list = await listModels(transport, t);
      if (list.kind === "ok") return list.info ? { ok: true, models: list.models, info: list.info } : { ok: true, models: list.models };
      if (!target.model) {
        return { ok: false, reason: "needs_model", message: `${target.label} doesn't list its models here. Type the model id you want to use and test again.` };
      }
      await pingModel(transport, { ...t, model: target.model });
      return { ok: true, models: null };
    } catch (err) {
      return keyCheckFailure(err, target.label, target.key);
    }
  };
}

/** Maps a failed key check (SDK, provider HTTP or transport error) to what the user is told. */
export function keyCheckFailure(err: unknown, label = "Anthropic", key?: string): Extract<KeyCheck, { ok: false }> {
  const status = err instanceof Anthropic.APIError ? err.status : err instanceof ProviderHttpError ? err.status : undefined;
  const detail = err instanceof ProviderHttpError && err.detail ? ` (${redactKeys(err.detail, key)})` : "";
  if (status === 401 || status === 403) {
    return { ok: false, reason: "rejected", message: `${label} rejected this key (HTTP ${status}). Check that you copied all of it and that it is active in your ${label} account.` };
  }
  if (status === 429) {
    return { ok: false, reason: "unverified", message: `${label} is rate-limiting this key right now (HTTP 429), so it couldn't be checked. Try again in a minute.` };
  }
  if (err instanceof ProviderHttpError && (status === 400 || status === 404 || status === 422)) {
    return { ok: false, reason: "rejected", message: `${label} refused the test request (HTTP ${status})${detail}. Check the model id and base URL.` };
  }
  if (err instanceof ProviderHttpError && status === 402) {
    return { ok: false, reason: "rejected", message: `${label} says this account is out of credit (HTTP 402)${detail}.` };
  }
  if (err instanceof TransportError) {
    if (err.kind === "blocked") return { ok: false, reason: "rejected", message: `${redactKeys(err.message, key)}. Only public https endpoints can be used.` };
    if (err.kind === "redirect") return { ok: false, reason: "rejected", message: `${err.message}. Check the base URL (it should be the API's address, not a web page).` };
    if (err.kind === "timeout") return { ok: false, reason: "unverified", message: `${label} took too long to answer, so the key couldn't be checked. Try again.` };
    return { ok: false, reason: "unverified", message: `Couldn't reach ${label} to check the key. Check the base URL or try again.` };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { ok: false, reason: "unverified", message: `Couldn't reach ${label} to check the key. Try again.` };
  }
  if (status !== undefined) {
    return { ok: false, reason: "unverified", message: `${label} answered HTTP ${status} while checking the key${detail}. Try again shortly.` };
  }
  return { ok: false, reason: "unverified", message: "The key couldn't be checked. Try again." };
}

// ---- Failures of a chat request made with the user's key --------------------------------------

/**
 * A user-facing error for a chat request that failed on the user's own key. `record` is true when
 * the failure is about the key or its provider account (it is then saved as the key's last error).
 * The server's key is never used instead.
 */
export function ownKeyFailure(err: unknown, label = "Anthropic", key?: string): { code: string; message: string; record: boolean } {
  const status = err instanceof Anthropic.APIError ? err.status : err instanceof ProviderHttpError ? err.status : undefined;
  const detail = err instanceof ProviderHttpError && err.detail ? `: ${redactKeys(err.detail, key)}` : "";
  if (status === 401 || status === 403) {
    return { code: "byok_rejected", message: `${label} rejected your API key (HTTP ${status})${detail}. Replace or remove it in Settings → AI.`, record: true };
  }
  if (status === 402) {
    return { code: "byok_no_credit", message: `${label} says your account is out of credit (HTTP 402)${detail}. Add credit with ${label}, then try again.`, record: true };
  }
  if (status === 429) {
    return {
      code: "byok_rate_limited",
      message: `${label} is rate-limiting your API key, or its account is out of quota (HTTP 429). Check your usage with ${label} or try again later.`,
      record: true,
    };
  }
  if (status === 400 || status === 404 || status === 422) {
    return {
      code: "byok_bad_request",
      message:
        err instanceof ProviderHttpError
          ? `${label} refused the request made with your key (HTTP ${status})${detail}. Check the model in Settings → AI.`
          : `${label} refused the request made with your key (HTTP ${status}). If your ${label} credit balance is used up, add credit at console.anthropic.com.`,
      record: true,
    };
  }
  if (err instanceof TransportError) {
    const message =
      err.kind === "blocked"
        ? `The request to ${label} was blocked: ${redactKeys(err.message, key)}. Only public https endpoints can be used.`
        : err.kind === "redirect"
          ? `${label}: ${err.message}. Check the base URL in Settings → AI.`
          : err.kind === "timeout"
            ? `${label} took too long to answer with your key. Try again.`
            : err.kind === "too_large"
              ? `${label} sent a response that was too large, so it was cut off.`
              : `Couldn't reach ${label} with your API key. Try again.`;
    return { code: err.kind === "network" || err.kind === "timeout" ? "byok_unreachable" : "byok_error", message, record: true };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { code: "byok_unreachable", message: `Couldn't reach ${label} with your API key. Try again.`, record: true };
  }
  if (status !== undefined) {
    return { code: "byok_error", message: `${label} returned an error for your API key (HTTP ${status})${detail}. Try again shortly.`, record: true };
  }
  return { code: "internal", message: "Something went wrong while answering.", record: false };
}
