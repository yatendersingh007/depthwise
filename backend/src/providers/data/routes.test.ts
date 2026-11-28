import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startTestApp } from "../../test/harness.js";
import { fakeFetch, freshBudgets, memorySnapshots } from "./fakeFetch.js";
import { maxAgeSec, dataRouter } from "./routes.js";
import { createDataServices, DATA_SOURCES } from "./services.js";
import type { SourceStatus } from "./services.js";

const CAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Calendar Events</title>
  <item>
    <title>New Zealand Retail Sales YoY</title>
    <link>https://www.myfxbook.com/forex-economic-calendar/new-zealand/retail-sales-yoy</link>
    <pubDate>Sun, 22 Nov 2026 21:45 GMT</pubDate>
    <description>&#60;table&#62;&#60;tr&#62;&#60;th&#62;Time left&#60;/th&#62;&#60;/tr&#62;&#60;tr&#62;&#60;td&#62;3600 seconds&#60;/td&#62;&#60;td&#62;&#60;span class=&#34;sprite sprite-common sprite-medium-impact&#34;&#62;&#60;/span&#62;&#60;/td&#62;&#60;td&#62;1.2%&#60;/td&#62;&#60;td&#62;1.5%&#60;/td&#62;&#60;td&#62;   &#60;/td&#62;&#60;/tr&#62;&#60;/table&#62;</description>
  </item>
</channel></rss>`;

const fng = { data: [{ value: "60", value_classification: "Greed", timestamp: "1763683200" }], metadata: { error: null } };

let server: Server;
let base: string;
let online = true;

beforeAll(async () => {
  const f = fakeFetch({
    "alternative.me": () => (online ? { body: fng } : { status: 500, body: "down" }),
    "forex-economic-calendar-events": { body: CAL_XML },
    "gdeltproject.org": { body: { articles: [{ url: "https://n.example/1", title: "Solana news", seendate: "20261121T000000Z", domain: "n.example" }] } },
  });
  const services = createDataServices({ fetch: f.fetch, budget: freshBudgets(), snapshots: memorySnapshots() });
  const app = express();
  app.use("/api/data", dataRouter(services));
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/data`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

afterEach(() => {
  delete process.env.DISABLED_SOURCES;
  delete process.env.CMC_API_KEY;
  delete process.env.COINALYZE_API_KEY;
  delete process.env.BILLING_ENABLED;
});

describe("/api/data", () => {
  it("lists every source with its credit line and why it is off, never its key", async () => {
    process.env.CMC_API_KEY = "secret-cmc";
    process.env.DISABLED_SOURCES = "gdelt";
    const list = (await (await fetch(`${base}/sources`)).json()) as SourceStatus[];
    expect(list.map((s) => s.id)).toEqual(DATA_SOURCES.map((s) => s.id));
    expect(list.find((s) => s.id === "cmc")).toMatchObject({ enabled: true });
    expect(list.find((s) => s.id === "gdelt")).toMatchObject({ enabled: false, reason: "disabled" });
    expect(list.find((s) => s.id === "coinalyze")).toMatchObject({ enabled: false, reason: "no_key", needs: "COINALYZE_API_KEY" });
    expect(list.find((s) => s.id === "frankfurter")).toMatchObject({ enabled: true });
    expect(list.find((s) => s.id === "tradingview")).toBeUndefined();
    expect(list.every((s) => s.credit.text && s.credit.url.startsWith("https://"))).toBe(true);
    expect(JSON.stringify(list)).not.toContain("secret-cmc");
  });

  it("answers an envelope with data, credit and freshness, and a browser cache lifetime", async () => {
    const res = await fetch(`${base}/sentiment/fear-greed`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    const body = await res.json();
    expect(body).toMatchObject({ source: "feargreed", feed: "daily_ref", stale: false, credit: { url: "https://alternative.me/crypto/fear-and-greed-index/" }, data: { latest: { value: 60 } } });
  });

  it("answers 503 source_no_key / source_disabled so the panel hides", async () => {
    const cmc = await fetch(`${base}/crypto/overview`);
    expect(cmc.status).toBe(503);
    expect(await cmc.json()).toMatchObject({ code: "source_no_key", source: "cmc" });
    process.env.DISABLED_SOURCES = "frankfurter";
    const fx = await fetch(`${base}/macro/fx`);
    expect(await fx.json()).toMatchObject({ code: "source_disabled" });
  });

  it("validates the coin and serves headlines", async () => {
    expect((await fetch(`${base}/news?base=sol;drop`)).status).toBe(400);
    const res = await fetch(`${base}/news?base=sol`);
    const body = await res.json();
    expect(body.data[0]).toMatchObject({ title: "Solana news", url: "https://n.example/1" });
    expect(body.credit.text).toBe("News index: GDELT Project");
  });

  it("returns the aggregate history (empty without snapshots yet)", async () => {
    process.env.COINALYZE_API_KEY = "k";
    const body = await (await fetch(`${base}/derivs/aggregate/history?base=BTC&days=7`)).json();
    expect(body).toMatchObject({ source: "coinalyze", base: "BTC", points: [] });
  });

  it("turns the stored aggregate history off with the source (kill switch, no key)", async () => {
    process.env.COINALYZE_API_KEY = "k";
    process.env.DISABLED_SOURCES = "coinalyze";
    const off = await fetch(`${base}/derivs/aggregate/history?base=BTC&days=7`);
    expect(off.status).toBe(503);
    expect(await off.json()).toMatchObject({ code: "source_disabled", source: "coinalyze" });
    delete process.env.DISABLED_SOURCES;
    delete process.env.COINALYZE_API_KEY;
    const noKey = await fetch(`${base}/derivs/aggregate/history?base=BTC&days=7`);
    expect(noKey.status).toBe(503);
    expect(await noKey.json()).toMatchObject({ code: "source_no_key" });
  });

  it("serves the forex calendar as an envelope and hides it while paid plans are live (non-commercial feed)", async () => {
    const res = await fetch(`${base}/fx/calendar`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    const body = await res.json();
    expect(body).toMatchObject({ source: "myfxbook", stale: false, credit: { url: "https://www.myfxbook.com/" } });
    expect(body.data[0]).toMatchObject({ title: "New Zealand Retail Sales YoY", country: "New Zealand", impact: "medium", previous: "1.2%", consensus: "1.5%", actual: null });
    process.env.BILLING_ENABLED = "true";
    const off = await fetch(`${base}/fx/calendar`);
    expect(off.status).toBe(503);
    expect(await off.json()).toMatchObject({ code: "source_disabled", source: "myfxbook" });
  });

  it("keeps the browser cache short for stale answers", () => {
    const info = DATA_SOURCES[0];
    expect(maxAgeSec(info, { data: 1, asOf: 0, fetchedAt: 0, stale: true })).toBe(15);
    expect(maxAgeSec(info, { data: 1, asOf: 0, fetchedAt: 0, stale: false }, 0)).toBe(300);
    expect(maxAgeSec(info, { data: 1, asOf: 0, fetchedAt: 0, stale: false }, info.ttlMs)).toBe(5);
  });
});

describe("mounted in the app", () => {
  it("serves /api/data/sources from createApp", async () => {
    const app = await startTestApp();
    try {
      const res = await fetch(`${app.base}/api/data/sources`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as unknown[]).length).toBe(DATA_SOURCES.length);
    } finally {
      await app.close();
    }
  });
});

describe("per-IP limit on the coin routes", () => {
  it("shares one small budget between news and aggregate, and leaves other routes alone", async () => {
    const f = fakeFetch({
      "alternative.me": { body: fng },
      "gdeltproject.org": { body: { articles: [{ url: "https://n.example/1", title: "News", seendate: "20261121T000000Z", domain: "n.example" }] } },
    });
    const services = createDataServices({ fetch: f.fetch, budget: freshBudgets(), snapshots: memorySnapshots() });
    const app = express();
    app.use("/api/data", dataRouter(services, { coinLimit: { windowMs: 60_000, max: 3 } }));
    const srv = createServer(app);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/data`;
    try {
      expect((await fetch(`${url}/news?base=sol`)).status).toBe(200);
      // No Coinalyze key here: the request is refused, but it still counts against the visitor.
      expect((await fetch(`${url}/derivs/aggregate?base=BTC`)).status).toBe(503);
      // A cached answer counts too.
      expect((await fetch(`${url}/news?base=sol`)).status).toBe(200);
      const gdeltCalls = f.calls.filter((c) => c.url.includes("gdeltproject.org")).length;
      expect(gdeltCalls).toBe(1);
      const over = await fetch(`${url}/news?base=doge`);
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await fetch(`${url}/derivs/aggregate?base=ETH`)).status).toBe(429);
      expect(f.calls.filter((c) => c.url.includes("gdeltproject.org")).length).toBe(gdeltCalls);
      // The history read and the other panels are not on this limit.
      expect((await fetch(`${url}/sentiment/fear-greed`)).status).toBe(200);
      expect((await fetch(`${url}/sources`)).status).toBe(200);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
