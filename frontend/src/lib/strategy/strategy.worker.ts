import { runJob } from "./job";
import { applyParams } from "./optimizer";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import type { FunctionConstructorLike } from "./script";
import type { BatchRow } from "./walkforward";

/**
 * Strategy worker. User scripts run here, so before handling a request the
 * global scope is locked down: network, storage, nested workers, messaging
 * and the code-generating constructors are removed, after the engine has
 * captured what it needs. Dynamic `import()` is syntax and can't be removed;
 * the worker script's own CSP (next.config.ts) denies it and every other
 * request. The main thread also enforces a time limit by terminating the
 * worker, which stops runaway loops.
 */

type Scope = { postMessage(message: unknown): void; onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null };
const scope = globalThis as unknown as Scope;
const post = scope.postMessage.bind(scope) as (message: WorkerResponse) => void;
const SafeFunction = Function as unknown as FunctionConstructorLike;

const BLOCKED = [
  "fetch",
  "fetchLater",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "EventSource",
  "Notification",
  "reportError",
  "WebAssembly",
  "importScripts",
  "indexedDB",
  "caches",
  "cookieStore",
  "BroadcastChannel",
  "Worker",
  "SharedWorker",
  "MessageChannel",
  "postMessage",
  "navigator",
  "eval",
  "Function",
  "setTimeout",
  "setInterval",
  "queueMicrotask",
  "requestAnimationFrame",
];

function lockDown() {
  const g = globalThis as Record<string, unknown>;
  for (const name of BLOCKED) {
    // Walk the prototype chain too (WorkerGlobalScope keeps most APIs on prototypes).
    for (let o: object | null = g; o; o = Object.getPrototypeOf(o)) {
      try {
        delete (o as Record<string, unknown>)[name];
      } catch {
        // non-configurable: shadowed below
      }
    }
    try {
      Object.defineProperty(g, name, { value: undefined, writable: false, configurable: false });
    } catch {
      // already non-configurable
    }
  }
  // `(function(){}).constructor` and friends would otherwise hand back a Function constructor.
  const protos = [Function.prototype, Object.getPrototypeOf(async function () {}), Object.getPrototypeOf(function* () {}), Object.getPrototypeOf(async function* () {})];
  for (const proto of protos) {
    try {
      Object.defineProperty(proto, "constructor", { value: undefined, writable: false, configurable: false });
    } catch {
      // ignore
    }
  }
}

scope.onmessage = (e) => {
  const req = e.data;
  scope.onmessage = null;
  lockDown();
  try {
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
