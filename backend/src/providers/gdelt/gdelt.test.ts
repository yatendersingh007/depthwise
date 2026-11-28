import { describe, expect, it, vi } from "vitest";
import { BudgetExhaustedError } from "../budget.js";
import { fakeFetch, freshBudgets, memorySnapshots } from "../data/fakeFetch.js";
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, GdeltProvider, isKnownCoin, parseArticles, parseSeenDate, queryFor, SPACING_MS, SpacedQueue } from "./index.js";
import { UpstreamError } from "../../exchanges/http.js";
import { fetchText, isTimeout, type FetchLike } from "../data/source.js";

const ARTICLES = {
  articles: [
    { url: "https://news.example/a", title: "Bitcoin climbs  past resistance", seendate: "20261121T101500Z", domain: "news.example", sourcecountry: "United States" },
    { url: "https://copy.example/a", title: "bitcoin climbs past resistance", seendate: "20261121T101000Z", domain: "copy.example" },
    { url: "javascript:alert(1)", title: "Bad link", seendate: "20261121T100000Z" },
    { url: "https://news.example/b", title: "Older story", seendate: "20261120T080000Z", domain: "news.example" },
  ],
};

describe("GDELT parsing", () => {
  it("builds quoted, OR'ed English queries", () => {
    expect(queryFor("btc")).toBe('"bitcoin" sourcelang:english');
    expect(queryFor("XRP")).toBe('("XRP" OR "ripple") sourcelang:english');
    expect(queryFor("WIF")).toBe('"WIF crypto" sourcelang:english');
  });

  it("keeps headline, outlet, time and a safe link; drops duplicates and unsafe links", () => {
    const list = parseArticles(JSON.stringify(ARTICLES));
    expect(list.map((h) => h.title)).toEqual(["Bitcoin climbs past resistance", "Older story"]);
    expect(list[0]).toMatchObject({ url: "https://news.example/a", domain: "news.example", seenAt: Date.UTC(2026, 10, 21, 10, 15), country: "United States" });
    expect(parseSeenDate("2026-11-21")).toBeNull();
  });

  it("reads GDELT's plain-text throttle notice as a back-off, and tolerates control characters", () => {
    expect(() => parseArticles("Please limit requests to one every 5 seconds")).toThrow(/rate-limiting/);
    expect(parseArticles("")).toEqual([]);
    expect(parseArticles('{"articles":[{"url":"https://x.example/","title":"Tab\there","seendate":"20261121T000000Z"}]}')[0].title).toBe("Tab here");
  });
});

describe("SpacedQueue", () => {
  it("starts jobs at least the spacing apart and refuses a long backlog", async () => {
    let t = 0;
    const starts: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      t += ms;
    });
    const q = new SpacedQueue(5000, 2, () => t, sleep);
    const job = async () => starts.push(t);
    const a = q.run(job);
    const b = q.run(job);
    await expect(q.run(job)).rejects.toBeInstanceOf(BudgetExhaustedError);
    await Promise.all([a, b]);
    expect(starts).toEqual([0, 5000]);
  });

  it("keeps going after a failed job", async () => {
    let t = 0;
    const q = new SpacedQueue(5000, 5, () => t, async (ms) => void (t += ms));
    await expect(q.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await expect(q.run(async () => "ok")).resolves.toBe("ok");
  });
});

describe("GdeltProvider", () => {
  it("queues one call per coin, caches it and never sends more than one call per 5 s", async () => {
    let t = 0;
    const f = fakeFetch({ "api.gdeltproject.org": { body: ARTICLES } });
    const p = new GdeltProvider({ fetch: f.fetch, now: () => t, budget: freshBudgets(() => t), sleep: async (ms) => void (t += ms) });
    const [btc, eth] = await Promise.all([p.headlines("BTC"), p.headlines("ETH")]);
    expect(btc.data).toHaveLength(2);
    expect(eth.data).toHaveLength(2);
    expect(f.calls).toHaveLength(2);
    expect(t).toBeGreaterThanOrEqual(5000);
    await p.headlines("btc");
    expect(f.calls).toHaveLength(2);
    expect(decodeURIComponent(f.calls[0].url)).toContain('"bitcoin" sourcelang:english');
  });

  it("snapshots headlines only for the fixed coin list, never for arbitrary bases", async () => {
    let t = Date.parse("2026-11-21T00:00:00Z");
    const snapshots = memorySnapshots();
    const f = fakeFetch({ "api.gdeltproject.org": { body: ARTICLES } });
    const p = new GdeltProvider({ fetch: f.fetch, now: () => t, budget: freshBudgets(() => t), sleep: async (ms) => void (t += ms), snapshots });
    await p.headlines("BTC");
    await p.headlines("AAAB");
    expect(snapshots.rows.map((r) => r.key)).toEqual(["BTC"]);
    expect(isKnownCoin("eth")).toBe(true);
    expect(isKnownCoin("constructor")).toBe(false);
  });
});

/** What Node's fetch throws when the TCP/TLS connection does not complete in 10 s (seen behind Zscaler). */
const connectTimeout = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" }) });

describe("telling a timeout from an unreachable host", () => {
  it("reads undici's connect timeout and our own deadline as timed out, everything else as unreachable", async () => {
    expect(isTimeout(connectTimeout())).toBe(true);
    expect(isTimeout(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe(true);
    expect(isTimeout(Object.assign(new TypeError("fetch failed"), { cause: { code: "ETIMEDOUT" } }))).toBe(true);
    expect(isTimeout(Object.assign(new TypeError("fetch failed"), { cause: { code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" } }))).toBe(false);
    expect(isTimeout(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }))).toBe(false);
    expect(isTimeout("x")).toBe(false);
    const fail = (e: unknown): FetchLike => async () => {
      throw e;
    };
    await expect(fetchText("GDELT Project", "https://x.example/", { fetch: fail(connectTimeout()) })).rejects.toMatchObject({ status: 504, message: "GDELT Project timed out" });
    await expect(fetchText("GDELT Project", "https://x.example/", { fetch: fail(new TypeError("fetch failed")) })).rejects.toMatchObject({ status: 504, message: "GDELT Project is unreachable" });
  });
});

describe("GdeltProvider when GDELT can't be reached", () => {
  /** A provider on a fake clock whose fetch fails `failFor` times (as a connect timeout) before it answers. */
  function setup(failFor: number | "always") {
    let t = Date.parse("2026-11-28T10:00:00Z");
    let n = 0;
    const attempts: number[] = [];
    const lines: string[] = [];
    const fetch: FetchLike = async () => {
      attempts.push(t);
      n++;
      if (failFor === "always" || n <= failFor) throw connectTimeout();
      return new Response(JSON.stringify(ARTICLES), { status: 200 });
    };
    const p = new GdeltProvider({ fetch, now: () => t, budget: freshBudgets(() => t), sleep: async (ms) => void (t += ms), log: (l) => lines.push(l) });
    return { p, attempts, lines, advance: (ms: number) => (t += ms), now: () => t };
  }

  it("retries a connect timeout once, no sooner than the 5 s spacing, and serves the answer", async () => {
    const h = setup(1);
    const r = await h.p.headlines("BTC");
    expect(r.data).toHaveLength(2);
    expect(h.attempts).toHaveLength(2);
    expect(h.attempts[1] - h.attempts[0]).toBeGreaterThanOrEqual(SPACING_MS);
    expect(h.lines).toEqual([]); // a recovered blip is not logged
  });

  it("after two failures stops dialling out for a back-off window, with one log line and a fail-fast answer", async () => {
    const h = setup("always");
    await expect(h.p.headlines("BTC")).rejects.toMatchObject({ status: 504, message: "GDELT Project timed out" });
    expect(h.attempts).toHaveLength(2);
    expect(h.lines).toEqual([`[gdelt] GDELT Project timed out; not calling GDELT again for ${BACKOFF_BASE_MS / 1000} s`]);
    // Other coins asked inside the window: no call, no 5 s queue wait, no further log line, a 503 + Retry-After answer.
    const before = h.now();
    for (const coin of ["ETH", "SOL", "XRP"]) {
      await expect(h.p.headlines(coin)).rejects.toSatisfy((e) => e instanceof BudgetExhaustedError && e.window === "paused" && e.retryAfterMs > 0 && e.retryAfterMs <= BACKOFF_BASE_MS);
    }
    expect(h.now()).toBe(before);
    expect(h.attempts).toHaveLength(2);
    expect(h.lines).toHaveLength(1);
    expect(h.p.queue.pending).toBe(0);
  });

  it("doubles the window with each further failure up to a cap, and a success clears it", async () => {
    const h = setup("always");
    const windows: number[] = [];
    for (let i = 0; i < 8; i++) {
      await h.p.headlines(`C${i}A`).catch(() => {});
      windows.push(Number(/for (\d+) s/.exec(h.lines.at(-1)!)![1]) * 1000);
      h.advance(BACKOFF_MAX_MS + 1000);
    }
    expect(windows).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000]);
    expect(BACKOFF_MAX_MS).toBe(600_000);
    // GDELT comes back: the next call after the window answers, and the next failure starts from the base again.
    const ok = setup(2);
    await ok.p.headlines("BTC").catch(() => {});
    expect(ok.lines).toHaveLength(1);
    ok.advance(BACKOFF_BASE_MS + 1000);
    expect((await ok.p.headlines("ETH")).data).toHaveLength(2);
  });

  it("keeps serving a cached answer through the window (stale beats unavailable)", async () => {
    let t = Date.parse("2026-11-28T10:00:00Z");
    let up = true;
    const lines: string[] = [];
    const fetch: FetchLike = async () => {
      if (up) return new Response(JSON.stringify(ARTICLES), { status: 200 });
      throw connectTimeout();
    };
    const p = new GdeltProvider({ fetch, now: () => t, budget: freshBudgets(() => t), sleep: async (ms) => void (t += ms), log: (l) => lines.push(l) });
    await p.headlines("BTC");
    up = false;
    t += 21 * 60_000; // past the 20 minute TTL: a refresh is due, and fails
    const stale = await p.headlines("BTC");
    expect(stale.stale).toBe(true);
    expect(stale.data).toHaveLength(2);
  });

  it("does not treat a rate-limit answer as an outage: no back-off window, no retry", async () => {
    let t = Date.parse("2026-11-28T10:00:00Z");
    let calls = 0;
    const lines: string[] = [];
    const fetch: FetchLike = async () => {
      calls++;
      return new Response("Please limit requests to one every 5 seconds or contact the owner.", { status: 429 });
    };
    const p = new GdeltProvider({ fetch, now: () => t, budget: freshBudgets(() => t), sleep: async (ms) => void (t += ms), log: (l) => lines.push(l) });
    await expect(p.headlines("BTC")).rejects.toSatisfy((e) => e instanceof UpstreamError && e.status === 503 && e.retryAfterMs !== undefined);
    expect(calls).toBe(1);
    expect(lines).toEqual([]);
  });
});
