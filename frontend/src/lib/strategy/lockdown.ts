/**
 * Globals a user script must not reach: network, storage, nested workers,
 * messaging, timers and the code-generating constructors.
 */
export const BLOCKED_GLOBALS = [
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
] as const;

/** The prototypes whose `.constructor` hands back a Function constructor. */
export function functionPrototypes(): object[] {
  return [
    Function.prototype,
    Object.getPrototypeOf(async function () {}),
    Object.getPrototypeOf(function* () {}),
    Object.getPrototypeOf(async function* () {}),
  ];
}

/**
 * Removes `BLOCKED_GLOBALS` from `g` (and its prototype chain) and the
 * `constructor` of each of `protos`. `protos` must be captured before the
 * call, because the call removes the global `Function` they are read from.
 */
export function lockDown(g: object, protos: readonly object[]): void {
  for (const name of BLOCKED_GLOBALS) {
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
  for (const proto of protos) {
    try {
      Object.defineProperty(proto, "constructor", { value: undefined, writable: false, configurable: false });
    } catch {
      // ignore
    }
  }
}
