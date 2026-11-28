import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpstreamError } from "../../exchanges/http.js";
import { openDatabase } from "../../db/index.js";
import type { DhanFetch } from "./client.js";
import { fetchQuotes } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { PrevCloseKeeper } from "./prevCloseKeeper.js";
import { PrevCloseStore } from "./prevCloseStore.js";
import { PrevCloseFiller, QuoteBatcher } from "./quotes.js";
import { DhanSession, THROTTLE_PAUSE_MS, THROTTLE_RETRY_MS } from "./session.js";

/**
 * Dhan allows one quote call a second and answers 429 ("rate-limiting this account") to a call that
 * comes sooner. Right after a restart the first /api/tickers request could get that 503 although a
 * retry a second later worked: the previous process had just called, or a background sweep of the
 * universe was ahead of the request. These tests run against a fake Dhan that enforces the limit.
 */

const GAP = 1050; // the real quote pace (ms), on a fake clock
const SERVER_MIN_GAP = 1000;

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-11-23T10:30:00+05:30") }));
afterEach(() => vi.useRealTimers());

interface Call {
  at: number;
  ids: number;
  status: number;
}

/** A Dhan whose quote API refuses (429) a call less than `minGap` after the previous one, like the real one. */
function rig(opts: { minGap?: number; lastCallAt?: number; holdMs?: number } = {}) {
  const calls: Call[] = [];
  let last = opts.lastCallAt ?? -Infinity;
  const fetch: DhanFetch = async (url, init) => {
    const at = Date.now();
    if (!url.endsWith("/marketfeed/quote")) return new Response("{}", { status: 404 });
    const body = JSON.parse(init.body ?? "{}") as Record<string, number[]>;
    const ids = Object.values(body).flat();
    const refused = at - last < (opts.minGap ?? SERVER_MIN_GAP);
    last = at;
    calls.push({ at, ids: ids.length, status: refused ? 429 : 200 });
    if (opts.holdMs) await new Promise((r) => setTimeout(r, opts.holdMs));
    if (refused) return new Response('{"errorCode":"DH-904"}', { status: 429 });
    const data: Record<string, Record<string, unknown>> = {};
    for (const [seg, list] of Object.entries(body)) {
      data[seg] = Object.fromEntries(
        list.map((id) => [String(id), { last_price: 100 + (id % 50), net_change: 2, last_trade_time: new Date(at + 19_800_000 - 20_000).toISOString().slice(0, 19).replace("T", " "), ohlc: { close: 98 + (id % 50) } }]),
      );
    }
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  const session = new DhanSession({ key: "owner", mode: "token", clientId: "1", accessToken: "tok", tokenExpiresAt: Date.now() + 86_400_000 }, { fetch, paceMs: { data: 0, quote: GAP } });
  return { session, calls, fetch };
}

const nse = (n: number): DhanInstrument => ({ symbol: `S${n}`, segment: "NSE_EQ", securityId: String(1000 + n), instrument: "EQUITY", exchange: "NSE", name: "x", underlying: `S${n}`, assetClass: "stock", tickSize: 0.05, lotSize: 1, calendarId: "XNSE" });
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("the quote pace", () => {
  it("never lets two quote calls out closer than the gap, however many callers are waiting", async () => {
    const { session, calls } = rig();
    const done = Array.from({ length: 6 }, (_, i) => fetchQuotes(session, [nse(i)]));
    await run(10_000);
    await Promise.all(done);
    expect(calls).toHaveLength(6);
    expect(calls.every((c) => c.status === 200)).toBe(true);
    for (let i = 1; i < calls.length; i++) expect(calls[i].at - calls[i - 1].at).toBeGreaterThanOrEqual(GAP);
  });

  it("serves an interactive call before background ones that queued earlier", async () => {
    const { session, calls } = rig();
    const order: string[] = [];
    const bg = (n: number) => fetchQuotes(session, [nse(n)], "background").then(() => order.push(`bg${n}`));
    const first = bg(0); // takes the free slot
    await run(1);
    const later = [bg(1), bg(2), bg(3)];
    const urgent = fetchQuotes(session, [nse(99)], "interactive").then(() => order.push("interactive"));
    await run(10_000);
    await Promise.all([first, ...later, urgent]);
    expect(order).toEqual(["bg0", "interactive", "bg1", "bg2", "bg3"]);
    expect(calls.every((c) => c.status === 200)).toBe(true);
  });
});

describe("a 429 from Dhan (the restart collision)", () => {
  it("is retried for an interactive call within a short bound instead of failing the request", async () => {
    // The previous process called 200 ms before this one's first call: Dhan refuses it.
    const { session, calls } = rig({ lastCallAt: Date.now() - 200 });
    const rows = fetchQuotes(session, [nse(1), nse(2)]);
    await run(5_000);
    expect((await rows).size).toBe(2);
    expect(calls.map((c) => c.status)).toEqual([429, 200]);
    // The retry went out after the pause, so Dhan's own count was clear.
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(THROTTLE_PAUSE_MS);
    expect(calls[1].at - calls[0].at).toBeLessThanOrEqual(THROTTLE_RETRY_MS);
  });

  it("gives up after the bound with the usual 503 throttle error (it does not retry forever)", async () => {
    const { session, calls } = rig({ minGap: 10 * 60_000, lastCallAt: Date.now() });
    const failed = fetchQuotes(session, [nse(1)]).then(
      () => null,
      (e: unknown) => e,
    );
    await run(10_000);
    const err = (await failed) as UpstreamError;
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err).toMatchObject({ status: 503, retryAfterMs: 2000 });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(calls.at(-1)!.at - calls[0].at).toBeLessThanOrEqual(THROTTLE_RETRY_MS + GAP);
  });

  it("is not retried for background work, but holds everything back for a moment", async () => {
    const { session, calls } = rig({ lastCallAt: Date.now() - 200 });
    const sweep = fetchQuotes(session, [nse(1)], "background").then(
      () => null,
      (e: unknown) => e,
    );
    await run(50);
    expect(await sweep).toBeInstanceOf(UpstreamError);
    expect(calls).toHaveLength(1);
    // An interactive call right behind it waits out the pause, then succeeds: no second 429.
    const urgent = fetchQuotes(session, [nse(2)]);
    await run(5_000);
    expect((await urgent).size).toBe(1);
    expect(calls.map((c) => c.status)).toEqual([429, 200]);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(THROTTLE_PAUSE_MS);
  });
});

describe("the quote batcher's priorities", () => {
  it("puts an interactive request's rows in the very next call, ahead of a background sweep that queued first", async () => {
    const calls: { first: number; n: number; priority: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const rowFor = (i: DhanInstrument) => ({ last_price: 1, ohlc: {}, net_change: 0, id: i.securityId });
    const batcher = new QuoteBatcher(
      async (list, priority) => {
        calls.push({ first: Number(list[0].securityId) - 1000, n: list.length, priority });
        if (calls.length === 1) await gate; // the sweep's first call is on its way
        return new Map(list.map((i) => [i, rowFor(i)]));
      },
      { ttlMs: 0, maxBatch: 100 },
    );
    const universe = Array.from({ length: 300 }, (_, i) => nse(i));
    const sweep = [batcher.get(universe.slice(0, 100), "background"), batcher.get(universe.slice(100, 200), "background"), batcher.get(universe.slice(200, 300), "background")];
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    // Rows 250-259 are asked for by a visitor while that call is out, behind queued sweep rows.
    const visitor = batcher.get(universe.slice(250, 260), "interactive");
    release();
    await visitor;
    // The next call after the sweep's first starts with the visitor's rows (priority interactive) ...
    expect(calls[1]).toMatchObject({ first: 250, priority: "interactive", n: 100 });
    // ... and the sweep rows ride along in the room left, so nothing is asked twice.
    await Promise.all(sweep);
    expect(calls.reduce((a, c) => a + c.n, 0)).toBe(300);
    expect(calls).toHaveLength(3);
    expect(calls[2].priority).toBe("background");
  });

  it("upgrades a row a sweep queued when a visitor asks for it, and spends the call as interactive", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const batcher = new QuoteBatcher(
      async (list, priority) => {
        calls.push(`${priority}:${list.length}`);
        if (calls.length === 1) await gate;
        return new Map(list.map((i) => [i, { last_price: 1 }]));
      },
      { ttlMs: 0, maxBatch: 10 },
    );
    const universe = Array.from({ length: 30 }, (_, i) => nse(i));
    const sweep = batcher.get(universe, "background");
    await vi.advanceTimersByTimeAsync(1);
    const visitor = batcher.get([universe[25]], "interactive");
    release();
    await Promise.all([sweep, visitor]);
    expect(calls).toEqual(["background:10", "interactive:10", "background:10"]);
  });
});

describe("a background sweep and an interactive request arriving together", () => {
  it("serves the request first, with no 503, never faster than a call a second", async () => {
    const universe = Array.from({ length: 2500 }, (_, i) => nse(i));
    const { session, calls } = rig({ holdMs: 300 });
    const store = new PrevCloseStore(openDatabase(":memory:"));
    (session as unknown as { prevStore: PrevCloseStore }).prevStore = store;
    const batcher = new QuoteBatcher((list, priority) => fetchQuotes(session, list, priority), { ttlMs: 0 });
    const keeper = new PrevCloseKeeper(session, batcher, new PrevCloseFiller({ gapMs: 0, backoffMs: 0 }), async () => universe);

    // The sweep starts and its first call is in flight when a visitor asks for 250 rows near the end of the list.
    keeper.poke();
    await run(100);
    expect(calls).toHaveLength(1);
    const requestedAt = Date.now();
    const visitor = batcher.get(universe.slice(2200, 2450), "interactive");
    await run(10_000);
    const rows = await visitor;

    expect(rows.size).toBe(250); // answered, not a 503
    expect(calls.every((c) => c.status === 200)).toBe(true);
    // The visitor's 250 rows are the very next call after the one in flight, ahead of the rest of the sweep
    // (1000 + 1000 + 500; its third chunk re-asks for rows the visitor's call has just cached).
    expect(calls.map((c) => c.ids).slice(0, 2)).toEqual([1000, 250]);
    expect(calls[1].at - requestedAt).toBeLessThanOrEqual(GAP + 300 + 50);
    for (let i = 1; i < calls.length; i++) expect(calls[i].at - calls[i - 1].at).toBeGreaterThanOrEqual(GAP);
    // And the sweep still stored every close it passed through.
    expect(store.count(session.fingerprint, "2026-11-23")).toBe(2500);
  });

  it("with a restart collision on top: still no 503 for the request", async () => {
    const universe = Array.from({ length: 1200 }, (_, i) => nse(i));
    const { session, calls } = rig({ lastCallAt: Date.now() - 300 });
    (session as unknown as { prevStore: PrevCloseStore }).prevStore = new PrevCloseStore(openDatabase(":memory:"));
    const batcher = new QuoteBatcher((list, priority) => fetchQuotes(session, list, priority), { ttlMs: 0 });
    const keeper = new PrevCloseKeeper(session, batcher, new PrevCloseFiller({ gapMs: 0, backoffMs: 0 }), async () => universe);
    keeper.poke();
    const visitor = batcher.get(universe.slice(0, 250), "interactive");
    await run(15_000);
    expect((await visitor).size).toBe(250);
    expect(calls.filter((c) => c.status === 200).length).toBeGreaterThanOrEqual(1);
  });
});
