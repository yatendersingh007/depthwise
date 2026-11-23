import { describe, expect, it } from "vitest";
import { listFuturesSymbols, tradfiListing } from "./binanceFutures.js";

const row = (symbol: string, contractType: string, underlyingType?: string, status = "TRADING") => ({
  symbol,
  baseAsset: symbol.replace(/USDT$/, ""),
  quoteAsset: "USDT",
  status,
  contractType,
  underlyingType,
  filters: [{ filterType: "PRICE_FILTER", tickSize: "0.01" }],
});

describe("Binance USD-M listing with TradFi perpetuals", () => {
  const list = listFuturesSymbols([
    row("BTCUSDT", "PERPETUAL", "COIN"),
    row("XAUUSDT", "TRADIFI_PERPETUAL", "COMMODITY"),
    row("XAGUSDT", "TRADIFI_PERPETUAL", "COMMODITY"),
    row("TSLAUSDT", "TRADIFI_PERPETUAL", "EQUITY"),
    row("SPYUSDT", "TRADIFI_PERPETUAL", "EQUITY"),
    row("ZZZQUSDT", "TRADIFI_PERPETUAL", "EQUITY"),
    row("SAMSUNGUSDT", "TRADIFI_PERPETUAL", "KR_EQUITY"),
    row("TENCENTUSDT", "TRADIFI_PERPETUAL", "HK_EQUITY"),
    row("OPENAIUSDT", "TRADIFI_PERPETUAL", "PREMARKET"),
    row("OURAUSDT", "TRADIFI_PERPETUAL", "PREMARKET", "SETTLING"),
    row("USDBRLUSDT", "TRADIFI_PERPETUAL", "FX"),
    row("NVDAUSDT", "TRADIFI_PERPETUAL", "EQUITY", "SETTLING"),
    row("CLUSDT", "TRADIFI_PERPETUAL", "COMMODITY", "SETTLING"),
    row("BTCUSDT_261225", "CURRENT_QUARTER", "COIN"),
  ]);
  const by = Object.fromEntries(list.map((s) => [s.symbol, s]));

  it("keeps crypto perpetuals as before and adds TradFi commodities and equities", () => {
    expect(list.map((s) => s.symbol)).toEqual(["BTCUSDT", "XAUUSDT", "XAGUSDT", "TSLAUSDT", "SPYUSDT", "ZZZQUSDT", "SAMSUNGUSDT", "TENCENTUSDT"]);
    expect(by.BTCUSDT.assetClass).toBeUndefined();
    expect(by.BTCUSDT.name).toBeUndefined();
  });

  it("leaves out pre-IPO, FX and non-trading (settling) contracts", () => {
    for (const s of ["OPENAIUSDT", "OURAUSDT", "USDBRLUSDT", "NVDAUSDT", "CLUSDT"]) expect(by[s], s).toBeUndefined();
  });

  it("marks gold and silver as commodities with perpetual names", () => {
    expect(by.XAUUSDT).toMatchObject({ market: "perp", exchange: "binance", assetClass: "commodity", name: "Gold (XAU/USD) perpetual", tickSize: 0.01 });
    expect(by.XAGUSDT).toMatchObject({ assetClass: "commodity", name: "Silver (XAG/USD) perpetual" });
  });

  it("lists shares as stocks and known funds as ETFs, named after the company or fund", () => {
    expect(by.TSLAUSDT).toMatchObject({ market: "perp", assetClass: "stock", name: "Tesla perpetual", tickSize: 0.01 });
    expect(by.SPYUSDT).toMatchObject({ assetClass: "etf", name: "SPDR S&P 500 ETF perpetual" });
    expect(by.SAMSUNGUSDT).toMatchObject({ assetClass: "stock", name: "Samsung Electronics perpetual" });
    // No name on file: the ticker stands in.
    expect(by.ZZZQUSDT).toMatchObject({ assetClass: "stock", name: "ZZZQ perpetual" });
  });

  it("classifies a single contract", () => {
    expect(tradfiListing({ symbol: "QQQUSDT", baseAsset: "QQQ", underlyingType: "EQUITY" })).toEqual({ assetClass: "etf", name: "Invesco QQQ ETF perpetual" });
    expect(tradfiListing({ symbol: "OPENAIUSDT", baseAsset: "OPENAI", underlyingType: "PREMARKET" })).toBeNull();
  });
});
