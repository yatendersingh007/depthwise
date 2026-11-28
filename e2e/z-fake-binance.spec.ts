import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Fixture mode only (E2E_BINANCE=fixture): proves the suite ran against the fake Binance server and that
 * the backend asked it for nothing it does not model. The file name sorts last, so by the time it runs the
 * whole suite has already driven the backend. In live mode the whole file is skipped.
 */
const FAKE = `http://localhost:${process.env.E2E_FAKE_BINANCE_PORT ?? 4299}`;

interface FakeStats {
  rest: Record<string, number>;
  unknown: string[];
  ws: { connections: number; subscribes: number; frames: number; streams: string[] };
}

test.describe("fake Binance", () => {
  test.skip(process.env.E2E_BINANCE !== "fixture", "only in fixture mode");

  test("the backend read its market data from the fake and asked for nothing it does not model", async ({ request }) => {
    const stats = (await (await request.get(`${FAKE}/__fake/stats`)).json()) as FakeStats;
    // REST: the symbol list, candles, tickers (charts, Markets panel, screener) all came from the fake.
    expect(stats.rest["GET /api/v3/exchangeInfo"] ?? 0).toBeGreaterThan(0);
    expect(stats.rest["GET /api/v3/klines"] ?? 0).toBeGreaterThan(0);
    expect(stats.rest["GET /api/v3/ticker/24hr"] ?? 0).toBeGreaterThan(0);
    // WebSocket: the backend's one upstream socket subscribed to the chart streams and got frames back.
    expect(stats.ws.connections).toBeGreaterThan(0);
    expect(stats.ws.subscribes).toBeGreaterThan(0);
    expect(stats.ws.frames).toBeGreaterThan(0);
    expect(stats.ws.streams).toContain("spot:btcusdt@kline_1h");
    // Nothing the fake does not model (those answer 404 and are listed here).
    expect(stats.unknown).toEqual([]);
  });

  test("with E2E_BLOCK_BACKEND_NET=1 no Binance, Bybit or OKX host was even attempted", async () => {
    test.skip(process.env.E2E_BLOCK_BACKEND_NET !== "1", "only when the backend's network is blocked");
    const log = path.resolve(__dirname, ".data/denied-hosts.log");
    const hosts = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    // Other hosts (for example Dhan's public instrument list) may be tried and refused; list them in the report.
    test.info().annotations.push({ type: "denied hosts", description: [...new Set(hosts)].join(", ") || "none" });
    expect(hosts.filter((h) => /binance|bybit|okx/i.test(h))).toEqual([]);
  });
});
