import { isObject } from "./storage";

/** Parses one WebSocket frame. Returns null for anything that is not a JSON object (binary, bad JSON, null, numbers, strings, arrays). */
export function parseFrame(data: unknown): unknown | null {
  if (typeof data !== "string") return null;
  try {
    const v: unknown = JSON.parse(data);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** Calls every listener; one that throws is logged and never stops the rest. */
export function callAll<A>(fns: Iterable<(a: A) => void>, arg: A, log: (e: unknown) => void = console.error): void {
  for (const fn of fns) {
    try {
      fn(arg);
    } catch (e) {
      log(e);
    }
  }
}
