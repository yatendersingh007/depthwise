import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Credentials } from "./binance.js";
import type { Environment } from "./config.js";
import type { SecretBox } from "../security/secretBox.js";

export type Exchange = "binance";

/** A stored key as the client sees it: never the key or secret themselves. */
export interface ApiKeySummary {
  id: string;
  exchange: Exchange;
  environment: Environment;
  label: string;
  /** e.g. "••••a1B2" */
  maskedKey: string;
  createdAt: number;
  lastUsedAt: number | null;
}

interface ApiKeyRow {
  id: string;
  user_id: string;
  exchange: Exchange;
  environment: Environment;
  label: string;
  key_hint: string;
  api_key_enc: string;
  api_secret_enc: string;
  created_at: number;
  last_used_at: number | null;
}

const toSummary = (r: ApiKeyRow): ApiKeySummary => ({
  id: r.id,
  exchange: r.exchange,
  environment: r.environment,
  label: r.label,
  maskedKey: `••••${r.key_hint}`,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
});

/** AAD for a stored secret: ties the ciphertext to its user, exchange, environment and field. */
const aad = (userId: string, exchange: string, env: string, field: "key" | "secret") => `${userId}|${exchange}|${env}|${field}`;

export type OrderRequest =
  | { status: "pending" }
  | { status: "done" | "failed"; response: { httpStatus: number; body: unknown } };

export function executionRepo(db: DatabaseSync, box: SecretBox | null) {
  const listKeys = db.prepare("SELECT * FROM api_keys WHERE user_id = ? ORDER BY environment");
  const keyFor = db.prepare("SELECT * FROM api_keys WHERE user_id = ? AND exchange = ? AND environment = ?");
  const upsertKey = db.prepare(
    `INSERT INTO api_keys (id, user_id, exchange, environment, label, key_hint, api_key_enc, api_secret_enc, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, exchange, environment) DO UPDATE SET
       id = excluded.id, label = excluded.label, key_hint = excluded.key_hint, api_key_enc = excluded.api_key_enc,
       api_secret_enc = excluded.api_secret_enc, created_at = excluded.created_at, last_used_at = NULL`,
  );
  const deleteKey = db.prepare("DELETE FROM api_keys WHERE id = ? AND user_id = ? RETURNING environment");
  const touchKey = db.prepare("UPDATE api_keys SET last_used_at = ? WHERE user_id = ? AND exchange = ? AND environment = ?");

  const getMode = db.prepare("SELECT mode FROM execution_settings WHERE user_id = ?");
  const putMode = db.prepare(
    `INSERT INTO execution_settings (user_id, mode, live_enabled_at) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET mode = excluded.mode, live_enabled_at = excluded.live_enabled_at`,
  );

  const getRequest = db.prepare("SELECT status, response FROM order_requests WHERE user_id = ? AND client_order_id = ?");
  const claimRequest = db.prepare(
    "INSERT INTO order_requests (user_id, client_order_id, environment, status, created_at) VALUES (?, ?, ?, 'pending', ?) ON CONFLICT DO NOTHING",
  );
  const finishRequest = db.prepare("UPDATE order_requests SET status = ?, response = ? WHERE user_id = ? AND client_order_id = ?");
  const releaseRequest = db.prepare("DELETE FROM order_requests WHERE user_id = ? AND client_order_id = ? AND status = 'pending'");
  const pruneRequests = db.prepare("DELETE FROM order_requests WHERE created_at < ? AND status IN ('done', 'failed')");

  return {
    listKeys: (userId: string) => (listKeys.all(userId) as unknown as ApiKeyRow[]).map(toSummary),

    /** Encrypts and stores (replacing any key for the same exchange + environment). */
    saveKey(userId: string, input: { exchange: Exchange; environment: Environment; label: string } & Credentials): ApiKeySummary {
      if (!box) throw new Error("Key encryption is not configured");
      const { exchange, environment, label, apiKey, apiSecret } = input;
      const id = randomUUID();
      const now = Date.now();
      upsertKey.run(
        id,
        userId,
        exchange,
        environment,
        label,
        apiKey.slice(-4),
        box.seal(apiKey, aad(userId, exchange, environment, "key")),
        box.seal(apiSecret, aad(userId, exchange, environment, "secret")),
        now,
      );
      return toSummary(keyFor.get(userId, exchange, environment) as unknown as ApiKeyRow);
    },

    /** Decrypted credentials for server-side signing only; never send these to a client. */
    credentials(userId: string, exchange: Exchange, environment: Environment): Credentials | undefined {
      const row = keyFor.get(userId, exchange, environment) as unknown as ApiKeyRow | undefined;
      if (!row || !box) return undefined;
      return {
        apiKey: box.open(row.api_key_enc, aad(userId, exchange, environment, "key")),
        apiSecret: box.open(row.api_secret_enc, aad(userId, exchange, environment, "secret")),
      };
    },

    /** The deleted key's environment, or undefined when it wasn't this user's. */
    deleteKey(userId: string, id: string): Environment | undefined {
      return (deleteKey.get(id, userId) as { environment: Environment } | undefined)?.environment;
    },

    touchKey: (userId: string, exchange: Exchange, environment: Environment) => void touchKey.run(Date.now(), userId, exchange, environment),

    mode: (userId: string): Environment => ((getMode.get(userId) as { mode: Environment } | undefined)?.mode === "live" ? "live" : "testnet"),
    setMode: (userId: string, mode: Environment) => void putMode.run(userId, mode, mode === "live" ? Date.now() : null),

    orderRequest(userId: string, clientOrderId: string): OrderRequest | undefined {
      const row = getRequest.get(userId, clientOrderId) as { status: "pending" | "done" | "failed"; response: string | null } | undefined;
      if (!row) return undefined;
      if (row.status === "pending" || row.response == null) return { status: "pending" };
      return { status: row.status, response: JSON.parse(row.response) };
    },
    /** True when this call reserved the id (no earlier request used it). */
    claimOrderRequest: (userId: string, clientOrderId: string, env: Environment) =>
      Number(claimRequest.run(userId, clientOrderId, env, Date.now()).changes) === 1,
    finishOrderRequest: (userId: string, clientOrderId: string, status: "done" | "failed", response: { httpStatus: number; body: unknown }) =>
      void finishRequest.run(status, JSON.stringify(response), userId, clientOrderId),
    /** Frees an id whose outcome is known to be "not placed", so the client may retry with it. */
    releaseOrderRequest: (userId: string, clientOrderId: string) => void releaseRequest.run(userId, clientOrderId),
    /**
     * Deletes finished (done or failed) order requests created before `olderThanMs` (epoch ms) and
     * returns how many. A pending row is never deleted: replaying its id with an unknown outcome could double an order.
     */
    pruneOrderRequests: (olderThanMs: number) => Number(pruneRequests.run(olderThanMs).changes),
  };
}

export type ExecutionRepo = ReturnType<typeof executionRepo>;
