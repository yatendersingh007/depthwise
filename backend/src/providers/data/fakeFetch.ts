import { RateBudget } from "../budget.js";
import type { DataSourceInfo, FetchLike, SnapshotSink } from "./source.js";

/** One canned answer: a body (object → JSON), or a function of the URL, with an optional status. */
export type FakeAnswer = { status?: number; body: unknown; headers?: Record<string, string> } | ((url: string) => { status?: number; body: unknown; headers?: Record<string, string> });

/**
 * Test-only fetch: answers the first route whose substring occurs in the URL; anything else is a
 * network failure, so a test can never reach the real network. `calls` records every URL and header set.
 */
export function fakeFetch(routes: Record<string, FakeAnswer>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new TypeError(`fetch failed: no fake route for ${url}`);
    const r = routes[key];
    const a = typeof r === "function" ? r(url) : r;
    const text = typeof a.body === "string" ? a.body : JSON.stringify(a.body);
    return new Response(text, { status: a.status ?? 200, headers: a.headers });
  };
  return { fetch: fn, calls };
}

/** A fresh, roomy budget per source so tests never share the process-wide registry. */
export const freshBudgets = (now: () => number = Date.now) => {
  const map = new Map<string, RateBudget>();
  return (info: DataSourceInfo) => {
    let b = map.get(info.id);
    if (!b) map.set(info.id, (b = new RateBudget(info.budget.name, info.budget.limits, now)));
    return b;
  };
};

/** In-memory market_snapshots. */
export function memorySnapshots(): SnapshotSink & { rows: { source: string; kind: string; key: string; time: number; payload: unknown }[] } {
  const rows: { source: string; kind: string; key: string; time: number; payload: unknown }[] = [];
  return {
    rows,
    put(source, kind, key, time, payload) {
      const i = rows.findIndex((r) => r.source === source && r.kind === kind && r.key === key && r.time === time);
      const row = { source, kind, key, time, payload: JSON.parse(JSON.stringify(payload)) };
      if (i >= 0) rows[i] = row;
      else rows.push(row);
    },
    list<T>(source: string, kind: string, key: string, opts: { from?: number; to?: number; limit?: number } = {}) {
      return rows
        .filter((r) => r.source === source && r.kind === kind && r.key === key && r.time >= (opts.from ?? 0) && r.time <= (opts.to ?? Number.MAX_SAFE_INTEGER))
        .sort((a, b) => b.time - a.time)
        .slice(0, opts.limit ?? 1000)
        .map((r) => ({ time: r.time, payload: r.payload as T }));
    },
  };
}
