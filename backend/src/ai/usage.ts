import type { DatabaseSync } from "node:sqlite";

/** 'YYYY-MM' in UTC. */
export const monthKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);

/** Whether an account has spent its one free AI request. */
export interface FreeRequest {
  used: boolean;
}

/**
 * The one free AI request per account, for life: `users.ai_free_used_at` (migration 056) is set once and
 * never reset, except when the request failed before any answer. Table ai_usage (migration 005) still
 * counts requests and tokens per month, for reporting and for the server-wide monthly cap.
 */
export function aiUsageRepo(db: DatabaseSync) {
  const usedAt = db.prepare("SELECT ai_free_used_at AS at FROM users WHERE id = ?");
  // One statement so two concurrent requests can't both take the free request.
  const claim = db.prepare("UPDATE users SET ai_free_used_at = ? WHERE id = ? AND ai_free_used_at IS NULL");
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
  const served = db.prepare("SELECT COALESCE(SUM(requests), 0) AS n FROM ai_usage WHERE month = ?");

  return {
    free(userId: string): FreeRequest {
      return { used: (usedAt.get(userId) as { at: number | null } | undefined)?.at != null };
    },
    /** Free requests served to everyone in a UTC month (what the server-wide cap counts). */
    servedInMonth(now = Date.now()): number {
      return Number((served.get(monthKey(now)) as { n: number }).n);
    },
    /** Takes the account's free request and returns the month it was counted in, or null when it was already used. */
    tryConsume(userId: string, now = Date.now()): string | null {
      if (claim.run(now, userId).changes === 0) return null;
      const month = monthKey(now);
      count.run(userId, month, now);
      return month;
    },
    /** Gives the free request back (the provider failed before doing any work). */
    refund(userId: string, month: string) {
      release.run(userId);
      uncount.run(Date.now(), userId, month);
    },
    recordTokens(userId: string, month: string, input: number, output: number) {
      addTokens.run(input, output, Date.now(), userId, month);
    },
  };
}

export type AiUsageRepo = ReturnType<typeof aiUsageRepo>;
