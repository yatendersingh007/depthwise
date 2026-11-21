import type { DatabaseSync } from "node:sqlite";

/** 'YYYY-MM' in UTC; credits reset at the start of each UTC month. */
export const monthKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);

/** Unix ms of the next UTC month start. */
export function nextMonthStart(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export interface Credits {
  used: number;
  limit: number;
  remaining: number;
  /** Unix ms when the monthly allowance resets. */
  resetsAt: number;
}

/** Monthly AI credits (table ai_usage, migration 005). */
export function aiUsageRepo(db: DatabaseSync) {
  const get = db.prepare("SELECT requests FROM ai_usage WHERE user_id = ? AND month = ?");
  // One statement so two concurrent requests can't both take the last credit.
  const consume = db.prepare(
    `INSERT INTO ai_usage (user_id, month, requests, updated_at) VALUES (?, ?, 1, ?)
     ON CONFLICT (user_id, month) DO UPDATE SET requests = requests + 1, updated_at = excluded.updated_at
     WHERE ai_usage.requests < ?`,
  );
  const refund = db.prepare(
    "UPDATE ai_usage SET requests = MAX(requests - 1, 0), updated_at = ? WHERE user_id = ? AND month = ?",
  );
  const addTokens = db.prepare(
    `UPDATE ai_usage SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, updated_at = ?
     WHERE user_id = ? AND month = ?`,
  );

  const used = (userId: string, month: string) => Number((get.get(userId, month) as { requests?: number } | undefined)?.requests ?? 0);

  return {
    credits(userId: string, limit: number, now = Date.now()): Credits {
      const u = used(userId, monthKey(now));
      return { used: u, limit, remaining: Math.max(limit - u, 0), resetsAt: nextMonthStart(now) };
    },
    /** Takes one credit and returns the month it was charged to, or null when the monthly limit is reached. */
    tryConsume(userId: string, limit: number, now = Date.now()): string | null {
      if (limit <= 0) return null;
      const month = monthKey(now);
      return consume.run(userId, month, now, limit).changes > 0 ? month : null;
    },
    refund(userId: string, month: string) {
      refund.run(Date.now(), userId, month);
    },
    recordTokens(userId: string, month: string, input: number, output: number) {
      addTokens.run(input, output, Date.now(), userId, month);
    },
  };
}

export type AiUsageRepo = ReturnType<typeof aiUsageRepo>;
