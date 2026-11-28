import type { DatabaseSync } from "node:sqlite";
import { executionRepo } from "./repo.js";

export interface ExecutionRetentionOptions {
  /** Finished order requests older than this many days are deleted. */
  days: number;
  /** Gap between sweeps (default 6 h). */
  intervalMs?: number;
  now?: () => number;
}

/**
 * Deletes finished (done or failed) order_requests rows past `days`, once at start and then every
 * `intervalMs`. Pending rows stay (see ExecutionRepo.pruneOrderRequests). Returns a function that stops it.
 */
export function startExecutionRetention(db: DatabaseSync, { days, intervalMs = 6 * 3600_000, now = Date.now }: ExecutionRetentionOptions): () => void {
  const repo = executionRepo(db, null);
  const run = () => {
    try {
      const n = repo.pruneOrderRequests(now() - days * 86_400_000);
      if (n > 0) console.log(`[execution] pruned ${n} order request rows`);
    } catch (err) {
      console.error(`[execution] order request cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
