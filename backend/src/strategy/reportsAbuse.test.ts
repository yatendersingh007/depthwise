import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_HTTP_SETTINGS } from "../context.js";
import { startTestApp } from "../test/harness.js";
import { MAX_REPORT_BYTES, reportsRepo } from "./reports.js";

/**
 * Security validation C, lead 15: GET /api/strategy/reports/:id is public, reads a stored snapshot of up
 * to 450 KB, parses and re-serialises it and bumps a view counter, so a link holder could repeat it with
 * no per IP limit at all. The same per IP backstop that guards /api/state and friends now covers it.
 */

let app: Awaited<ReturnType<typeof startTestApp>> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const snapshot = (pad = "") => ({ v: 1, title: "EMA cross on BTC", symbols: ["BTCUSDT"], interval: "1H", metrics: { netProfit: 1 }, pad });

describe("lead 15: reading a shared report is limited per IP", () => {
  it("answers 429 with Retry-After once one IP spends the backstop budget, and the budget is shared with the other backstopped routes", async () => {
    app = await startTestApp({}, undefined, { http: { ...DEFAULT_HTTP_SETTINGS, backstopLimit: { windowMs: 60_000, max: 3 } } });
    const owner = app.client();
    await owner.register();
    const made = await owner.post("/api/strategy/reports", { snapshot: snapshot() });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    // The create above and the list below count against the same per IP budget as every read.
    const reader = app.client();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await reader.get(`/api/strategy/reports/${id}`)).status);
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(3);
    expect(statuses.at(-1)).toBe(429);
    const limited = await reader.get(`/api/strategy/reports/${id}`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    // The view counter is bumped only for requests that got through.
    const views = (app.ctx.db.prepare("SELECT views FROM strategy_reports WHERE id = ?").get(id) as { views: number }).views;
    expect(views).toBe(statuses.filter((s) => s === 200).length);
  });

  it("an honest reader (a page load, a few refreshes) is not affected at the default budget", async () => {
    app = await startTestApp();
    const owner = app.client();
    await owner.register();
    const id = (await owner.post("/api/strategy/reports", { snapshot: snapshot() })).body.id as string;
    for (let i = 0; i < 20; i++) expect((await app.client().get(`/api/strategy/reports/${id}`)).status).toBe(200);
  });
});

describe("lead 15: per request work (measurement)", () => {
  it("counts bytes and times one repo read of a 440 KB snapshot against a tiny one", async () => {
    const a = await startTestApp();
    try {
      const repo = reportsRepo(a.ctx.db);
      a.ctx.db.exec("INSERT INTO users (id, email, display_name, created_at) VALUES ('u1', 'u1@example.com', 'U', 0)");
      const big = JSON.stringify(snapshot("x".repeat(MAX_REPORT_BYTES - 1000)));
      const small = JSON.stringify(snapshot());
      const bigId = repo.create("u1", "big", big).id;
      const smallId = repo.create("u1", "small", small).id;
      const time = (id: string) => {
        const t0 = performance.now();
        for (let i = 0; i < 100; i++) JSON.stringify(repo.get(id));
        return (performance.now() - t0) / 100;
      };
      time(smallId);
      const ms = { big: time(bigId), small: time(smallId) };
      console.log(`[lead 15] per read (query + view bump + parse + stringify): ${Buffer.byteLength(big)} B snapshot ${ms.big.toFixed(2)} ms, ${Buffer.byteLength(small)} B snapshot ${ms.small.toFixed(3)} ms`);
      expect(Buffer.byteLength(big)).toBeLessThanOrEqual(MAX_REPORT_BYTES);
    } finally {
      await a.close();
    }
  });
});
