import type { DatabaseSync } from "node:sqlite";
import type { FeedbackBody } from "./schemas.js";

export interface FeedbackTotals {
  helpful: number;
  wrong: number;
}

/** Answer ratings (table ai_feedback, migration 041). */
export function aiFeedbackRepo(db: DatabaseSync) {
  const upsert = db.prepare(
    `INSERT INTO ai_feedback (user_id, answer_id, rating, symbol, interval, tools, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, answer_id) DO UPDATE SET rating = excluded.rating, symbol = excluded.symbol,
       interval = excluded.interval, tools = excluded.tools, created_at = excluded.created_at`,
  );
  const remove = db.prepare("DELETE FROM ai_feedback WHERE user_id = ? AND answer_id = ?");
  const totals = db.prepare("SELECT rating, COUNT(*) AS n FROM ai_feedback WHERE created_at >= ? GROUP BY rating");

  return {
    /** Records (or with a null rating, withdraws) one user's rating of one answer. */
    rate(userId: string, body: FeedbackBody, now = Date.now()) {
      if (body.rating === null) {
        remove.run(userId, body.answerId);
        return;
      }
      upsert.run(userId, body.answerId, body.rating, body.symbol ?? null, body.interval ?? null, [...new Set(body.tools ?? [])].join(","), now);
    },
    /** Ratings since `since` (unix ms), for quality checks. */
    totals(since = 0): FeedbackTotals {
      const out: FeedbackTotals = { helpful: 0, wrong: 0 };
      for (const row of totals.all(since) as { rating: keyof FeedbackTotals; n: number }[]) out[row.rating] = Number(row.n);
      return out;
    },
  };
}
