import { describe, expect, it, vi } from "vitest";
import { BudgetExhaustedError } from "../budget.js";
import { fakeFetch, freshBudgets, memorySnapshots } from "../data/fakeFetch.js";
import { GdeltProvider, isKnownCoin, parseArticles, parseSeenDate, queryFor, SpacedQueue } from "./index.js";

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
