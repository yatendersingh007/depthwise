import type { Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filterMaster } from "../../brokers/dhan/instruments.js";
import { resetUpstreamLog, sendUpstreamError } from "../../exchanges/errors.js";
import { UpstreamError } from "../../exchanges/http.js";
import { CmcProvider } from "../cmc/index.js";
import { CoinalyzeProvider } from "../coinalyze/index.js";
import { parseEnergy } from "../eia/index.js";
import { parseFearGreed } from "../feargreed/index.js";
import { parseFx } from "../frankfurter/index.js";
import { parseObservations } from "../fred/index.js";
import { MetalsProvider } from "../metals/index.js";
import { TreasuryProvider } from "../treasury/index.js";
import { parseIndicator } from "../worldbank/index.js";
import { fakeFetch, freshBudgets } from "./fakeFetch.js";

/**
 * A provider that cannot read what a source sent is an upstream failure with a message the data
 * panel can show, not an internal bug: sendUpstreamError keeps its text instead of "Internal server error".
 */

afterEach(() => {
  delete process.env.CMC_API_KEY;
  delete process.env.COINALYZE_API_KEY;
  resetUpstreamLog();
  vi.restoreAllMocks();
});

const budget = () => freshBudgets();
async function* lines(...rows: string[]) {
  for (const r of rows) yield `${r}\n`;
}

const cases: { name: string; message: string; run: () => unknown | Promise<unknown> }[] = [
  {
    name: "CoinMarketCap",
    message: "CoinMarketCap: API key invalid",
    run: () => {
      process.env.CMC_API_KEY = "k";
      const f = fakeFetch({ "global-metrics": { body: { status: { error_code: 1001, error_message: "API key invalid" } } }, "listings/latest": { body: { data: [] } } });
      return new CmcProvider({ fetch: f.fetch, budget: budget() }).overview();
    },
  },
  { name: "FRED", message: "FRED: Bad Request.", run: () => parseObservations("DFF", "Fed funds", { error_message: "Bad Request." }) },
  { name: "EIA", message: "EIA: API_KEY_MISSING", run: () => parseEnergy({ error: "API_KEY_MISSING" } as never) },
  { name: "alternative.me", message: "alternative.me: limit reached", run: () => parseFearGreed({ metadata: { error: "limit reached" } }) },
  { name: "World Bank", message: "World Bank returned data we could not read", run: () => parseIndicator({ not: "an array" }) },
  { name: "World Bank (message)", message: "World Bank: Invalid format", run: () => parseIndicator([{ message: [{ key: "120", value: "Invalid format" }] }, null]) },
  { name: "Frankfurter", message: "Frankfurter answered in another base currency", run: () => parseFx({ base: "EUR" } as never) },
  {
    name: "Treasury",
    message: "The Treasury feed returned no yields",
    run: () => new TreasuryProvider({ fetch: fakeFetch({ daily_treasury_yield_curve: { body: "<feed></feed>" } }).fetch, budget: budget() }).curve(),
  },
  {
    name: "metals",
    message: "The currency API returned no metal prices",
    run: () => new MetalsProvider({ fetch: fakeFetch({ "currency-api": { body: { date: "2026-11-28", usd: {} } } }).fetch, budget: budget() }).board(),
  },
  {
    name: "Coinalyze",
    message: "Coinalyze returned an unexpected market list",
    run: () => {
      process.env.COINALYZE_API_KEY = "k";
      const f = fakeFetch({ "future-markets": { body: { oops: true } }, "/exchanges": { body: [] } });
      return new CoinalyzeProvider({ fetch: f.fetch, budget: budget() }).aggregate("BTC");
    },
  },
  { name: "Dhan master (empty)", message: "Dhan instrument master is empty", run: () => filterMaster(lines(), "2026-11-29") },
  { name: "Dhan master (columns)", message: "Dhan instrument master has no EXCH_ID column", run: () => filterMaster(lines("SEGMENT,SECURITY_ID"), "2026-11-29") },
];

describe("provider shape errors reach the client as their own message", () => {
  it.each(cases)("$name", async ({ message, run }) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = await Promise.resolve()
      .then(run)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).message).toBe(message);

    const out = { code: 0, body: undefined as unknown };
    const r = { setHeader: () => r, status: (c: number) => ((out.code = c), r), json: (b: unknown) => ((out.body = b), r) } as unknown as Response;
    sendUpstreamError(r, err);
    expect(out.code).toBe(502);
    expect(out.body).toEqual({ error: message });
    expect(error).not.toHaveBeenCalled();
  });
});
