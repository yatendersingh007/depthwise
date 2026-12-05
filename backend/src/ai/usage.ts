import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** 'YYYY-MM' in UTC. */
export const monthKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);

const DAY_MS = 86_400_000;
const dayStart = (now: number) => Math.floor(now / DAY_MS) * DAY_MS;
const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
const nextMonthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
};

/**
 * The mailbox an address really delivers to, so aliases of one mailbox count once: lower case, nothing after
 * a "+" in the local part, and no dots in Gmail addresses (googlemail.com is gmail.com).
 */
export function normaliseEmail(email: string): string {
  const [rawLocal = "", rawDomain = ""] = email.trim().toLowerCase().split("@");
  let local = rawLocal.split("+")[0] ?? "";
  let domain = rawDomain;
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replaceAll(".", "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}

const hashOf = (kind: "email" | "google", value: string) => createHash("sha256").update(`depthwise-free-request:${kind}:${value}`).digest("hex");

/** Whether an account has spent its one free AI request. */
export interface FreeRequest {
  used: boolean;
}

/** Server-wide limits on how many free requests are handed out. 0 pauses the free request. */
export interface FreeCaps {
  monthly: number;
  daily: number;
}

export type Consume =
  | { ok: true; month: string }
  /** This account, or this mailbox or Google account under an earlier sign-up, already had it. */
  | { ok: false; reason: "used" }
  /** A server-wide cap is reached. Nothing was taken from the account. */
  | { ok: false; reason: "paused" };

/**
 * The one free AI request per person, for life. `users.ai_free_used_at` (migration 056) marks the account;
 * `ai_free_claims` (058) marks the identity (normalised email, Google account) and outlives the account. Both are
 * written in one transaction together with the check of the server-wide caps, so concurrent requests can neither
 * take two free requests nor overshoot a cap. Table ai_usage (migration 005) still counts requests and tokens
 * per month, for reporting only.
 */
export function aiUsageRepo(db: DatabaseSync) {
  const usedAt = db.prepare("SELECT ai_free_used_at AS at FROM users WHERE id = ?");
  const identity = db.prepare("SELECT email, google_sub AS sub, ai_free_used_at AS at FROM users WHERE id = ?");
  const claimed = db.prepare("SELECT 1 AS x FROM ai_free_claims WHERE id_hash IN (?, ?)");
  const claimedRange = db.prepare("SELECT COUNT(*) AS n FROM ai_free_claims WHERE kind = 'email' AND claimed_at >= ? AND claimed_at < ?");
  const addClaim = db.prepare("INSERT OR IGNORE INTO ai_free_claims (id_hash, kind, claimed_at) VALUES (?, ?, ?)");
  const dropClaim = db.prepare("DELETE FROM ai_free_claims WHERE id_hash IN (?, ?)");
  const mark = db.prepare("UPDATE users SET ai_free_used_at = ? WHERE id = ? AND ai_free_used_at IS NULL");
  const release = db.prepare("UPDATE users SET ai_free_used_at = NULL WHERE id = ?");
  const count = db.prepare(
    `INSERT INTO ai_usage (user_id, month, requests, updated_at) VALUES (?, ?, 1, ?)
     ON CONFLICT (user_id, month) DO UPDATE SET requests = requests + 1, updated_at = excluded.updated_at`,
  );
  const uncount = db.prepare("UPDATE ai_usage SET requests = MAX(requests - 1, 0), updated_at = ? WHERE user_id = ? AND month = ?");
  const addTokens = db.prepare(
    `UPDATE ai_usage SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, updated_at = ?
     WHERE user_id = ? AND month = ?`,
  );

  const hashesOf = (row: { email: string; sub: string | null }) => ({
    email: hashOf("email", normaliseEmail(row.email)),
    // A second hash that never matches stands in for "no Google account", so the statements keep two parameters.
    google: row.sub ? hashOf("google", row.sub) : hashOf("google", ""),
    hasGoogle: Boolean(row.sub),
  });

  /** Free requests handed out in the UTC month / day that contains `now`. */
  const servedInMonth = (now = Date.now()) => Number((claimedRange.get(monthStart(now), nextMonthStart(now)) as { n: number }).n);
  const servedToday = (now = Date.now()) => Number((claimedRange.get(dayStart(now), dayStart(now) + DAY_MS) as { n: number }).n);
  const capped = (caps: FreeCaps, now = Date.now()) => servedInMonth(now) >= caps.monthly || servedToday(now) >= caps.daily;

  return {
    free(userId: string): FreeRequest {
      return { used: (usedAt.get(userId) as { at: number | null } | undefined)?.at != null };
    },
    /** Free requests handed out in a UTC month, all accounts together (what the monthly cap counts). */
    servedInMonth,
    servedToday,
    /** A server-wide cap is reached, so no new free request is handed out. */
    capped,
    /**
     * Takes the account's free request, unless it (or its mailbox or Google account) already had it, or a cap is
     * reached. One transaction: the checks and the writes cannot be interleaved by another request.
     */
    tryConsume(userId: string, caps: FreeCaps, now = Date.now()): Consume {
      const row = identity.get(userId) as { email: string; sub: string | null; at: number | null } | undefined;
      if (!row) return { ok: false, reason: "used" };
      if (row.at !== null) return { ok: false, reason: "used" };
      const h = hashesOf(row);
      db.exec("BEGIN IMMEDIATE");
      try {
        if (claimed.get(h.email, h.google)) {
          // An earlier sign-up of the same person had it: show this account as used too.
          mark.run(now, userId);
          db.exec("COMMIT");
          return { ok: false, reason: "used" };
        }
        if (capped(caps, now)) {
          db.exec("COMMIT");
          return { ok: false, reason: "paused" };
        }
        addClaim.run(h.email, "email", now);
        if (h.hasGoogle) addClaim.run(h.google, "google", now);
        if (mark.run(now, userId).changes === 0) {
          db.exec("ROLLBACK");
          return { ok: false, reason: "used" };
        }
        const month = monthKey(now);
        count.run(userId, month, now);
        db.exec("COMMIT");
        return { ok: true, month };
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    /** Gives the free request back (the provider failed before doing any work). */
    refund(userId: string, month: string) {
      const row = identity.get(userId) as { email: string; sub: string | null; at: number | null } | undefined;
      db.exec("BEGIN IMMEDIATE");
      try {
        if (row) {
          const h = hashesOf(row);
          dropClaim.run(h.email, h.google);
        }
        release.run(userId);
        uncount.run(Date.now(), userId, month);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    recordTokens(userId: string, month: string, input: number, output: number) {
      addTokens.run(input, output, Date.now(), userId, month);
    },
  };
}

export type AiUsageRepo = ReturnType<typeof aiUsageRepo>;
