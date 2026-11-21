import { runJob } from "./job";
import { functionPrototypes, lockDown } from "./lockdown";
import { applyParams } from "./optimizer";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import type { FunctionConstructorLike } from "./script";
import type { BatchRow } from "./walkforward";

/**
 * Strategy worker. User scripts run here, so before handling a request the
 * global scope is locked down (see lockdown.ts), after the engine has
 * captured what it needs. Dynamic `import()` is syntax and can't be removed;
 * the worker script's own CSP (next.config.ts) denies it and every other
 * request. The main thread also enforces a time limit by terminating the
 * worker, which stops runaway loops.
 */

type Scope = { postMessage(message: unknown): void; onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null };
const scope = globalThis as unknown as Scope;
const post = scope.postMessage.bind(scope) as (message: WorkerResponse) => void;
const SafeFunction = Function as unknown as FunctionConstructorLike;
const PROTOS = functionPrototypes();

scope.onmessage = (e) => {
  const req = e.data;
  scope.onmessage = null;
  try {
    lockDown(globalThis, PROTOS);
    if (req.kind === "run") {
      post({ kind: "result", output: runJob(req.job, SafeFunction) });
    } else {
      const rows: BatchRow[] = [];
      for (const combo of req.combos) {
        const job = { ...req.job, source: applyParams(req.job.source, combo) };
        rows.push({ combo, metrics: runJob(job, SafeFunction).metrics });
        post({ kind: "progress", done: rows.length });
      }
      post({ kind: "batch", rows });
    }
  } catch (err) {
    post({ kind: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
