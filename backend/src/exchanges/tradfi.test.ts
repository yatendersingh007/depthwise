import { describe, expect, it } from "vitest";
import { listFuturesSymbols } from "./binanceFutures.js";

const row = (symbol: string, contractType: string, underlyingType?: string, status = "TRADING") => ({
  symbol,
  baseAsset: symbol.replace(/USDT$/, ""),
  quoteAsset: "USDT",
  status,
  contractType,
  underlyingType,
  filters: [{ filterType: "PRICE_FILTER", tickSize: "0.01" }],
});

describe("Binance USD-M listing with TradFi commodities", () => {
  const list = listFuturesSymbols([
    row("BTCUSDT", "PERPETUAL", "COIN"),
    row("XAUUSDT", "TRADIFI_PERPETUAL", "COMMODITY"),
    row("XAGUSDT", "TRADIFI_PERPETUAL", "COMMODITY"),
    row("TSLAUSDT", "TRADIFI_PERPETUAL", "EQUITY"),
    row("CLUSDT", "TRADIFI_PERPETUAL", "COMMODITY", "SETTLING"),
    row("BTCUSDT_261225", "CURRENT_QUARTER", "COIN"),
  ]);
  const by = Object.fromEntries(list.map((s) => [s.symbol, s]));

  it("keeps crypto perpetuals as before and adds commodity TradFi perpetuals only", () => {
    expect(list.map((s) => s.symbol)).toEqual(["BTCUSDT", "XAUUSDT", "XAGUSDT"]);
    expect(by.BTCUSDT.assetClass).toBeUndefined();
    expect(by.BTCUSDT.name).toBeUndefined();
  });

  it("marks gold and silver as commodities with perpetual names", () => {
    expect(by.XAUUSDT).toMatchObject({ market: "perp", exchange: "binance", assetClass: "commodity", name: "Gold (XAU/USD) perpetual", tickSize: 0.01 });
    expect(by.XAGUSDT).toMatchObject({ assetClass: "commodity", name: "Silver (XAG/USD) perpetual" });
  });
});
