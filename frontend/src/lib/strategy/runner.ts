import type { BacktestJob, BacktestOutput } from "./job";
import type { Combo } from "./optimizer";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import type { BatchRow, Executor } from "./walkforward";

/** A single backtest (or one optimizer combination) must finish within this time. */
export const TIME_LIMIT_MS = 20_000;

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

/** Workers for parallel optimization: leave a couple of cores for the page and the charts. */
export function workerCount(): number {
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, cores - 2));
}

const spawn = () => new Worker(new URL("./strategy.worker.ts", import.meta.url), { type: "module", name: "strategy" });

/**
 * Sends one request to a fresh worker and resolves with its final response.
 * The worker is terminated when it answers, errors, is cancelled, or goes
 * TIME_LIMIT_MS without reporting progress.
 */
function call(req: WorkerRequest, signal: AbortSignal | undefined, onProgress?: (done: number) => void): Promise<WorkerResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const worker = spawn();
    let timer = 0;
    const finish = (fn: () => void) => {
      window.clearTimeout(timer);
      worker.terminate();
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => finish(() => reject(new Error(`Stopped after ${TIME_LIMIT_MS / 1000}s without finishing (an endless loop in the script, or too much history).`))),
        TIME_LIMIT_MS,
      );
    };
    const onAbort = () => finish(() => reject(new CancelledError()));
    signal?.addEventListener("abort", onAbort);
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg?.kind === "progress") {
        arm();
        onProgress?.(msg.done);
      } else if (msg?.kind === "error") finish(() => reject(new Error(msg.message)));
      else if (msg?.kind === "result" || msg?.kind === "batch") finish(() => resolve(msg));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      finish(() => reject(new Error(e.message || "The strategy worker crashed.")));
    };
    arm();
    worker.postMessage(req);
  });
}

export async function runInWorker(job: BacktestJob, signal?: AbortSignal): Promise<BacktestOutput> {
  const res = await call({ kind: "run", job }, signal);
  if (res.kind !== "result") throw new Error("Unexpected worker response.");
  return res.output;
}

/** Runs every combination, split across parallel workers. `onProgress` gets the number finished. */
export async function batchInWorkers(job: BacktestJob, combos: Combo[], signal?: AbortSignal, onProgress?: (done: number) => void): Promise<BatchRow[]> {
  const n = Math.min(workerCount(), combos.length);
  const chunks: Combo[][] = Array.from({ length: n }, () => []);
  combos.forEach((c, i) => chunks[i % n].push(c));
  const done = new Array(n).fill(0);
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  signal?.addEventListener("abort", cancel);
  try {
    const parts = await Promise.all(
      chunks.map(async (chunk, k) => {
        const res = await call({ kind: "batch", job, combos: chunk }, ctrl.signal, (d) => {
          done[k] = d;
          onProgress?.(done.reduce((a, b) => a + b, 0));
        });
        if (res.kind !== "batch") throw new Error("Unexpected worker response.");
        return res.rows;
      }),
    ).catch((err) => {
      ctrl.abort(); // stop the sibling workers
      throw signal?.aborted ? new CancelledError() : err;
    });
    return parts.flat();
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export const workerExecutor = (signal?: AbortSignal, onProgress?: (done: number) => void): Executor => ({
  batch: (job, combos) => batchInWorkers(job, combos, signal, onProgress),
  run: (job) => runInWorker(job, signal),
});
