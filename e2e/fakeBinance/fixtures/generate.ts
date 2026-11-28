/**
 * Writes the static fixtures the fake Binance server serves: the spot and USD-M futures listings and
 * the market universe (base prices and 24h volumes that anchor the deterministic price model).
 *
 *   npx tsx e2e/fakeBinance/fixtures/generate.ts
 *
 * The output is committed, so the e2e run never needs this script. Edit the tables below and run it
 * again to change the universe. Prices are round, made-up anchors in the neighbourhood of real
 * levels; nothing here is a recording of a live market.
 */
import fs from "node:fs";
import path from "node:path";

/** [base, anchor price in USDT, 24h quote volume in USDT, tick size, volatility factor (1 = typical)] */
type Row = [base: string, price: number, volumeUsd: number, tick: number, vol: number];

const CRYPTO: Row[] = [
  ["BTC", 98_000, 2_400_000_000, 0.01, 1],
  ["ETH", 3_600, 1_300_000_000, 0.01, 1.2],
  ["BNB", 720, 190_000_000, 0.01, 0.9],
  ["SOL", 210, 520_000_000, 0.01, 1.6],
  ["XRP", 2.4, 460_000_000, 0.0001, 1.4],
  ["DOGE", 0.38, 310_000_000, 0.00001, 1.8],
  ["ADA", 0.95, 140_000_000, 0.0001, 1.5],
  ["TRX", 0.27, 90_000_000, 0.00001, 0.8],
  ["AVAX", 42, 120_000_000, 0.01, 1.7],
  ["LINK", 19, 110_000_000, 0.001, 1.5],
  ["TON", 5.4, 60_000_000, 0.001, 1.4],
  ["DOT", 7.6, 70_000_000, 0.001, 1.5],
  ["MATIC", 0.62, 50_000_000, 0.0001, 1.5],
  ["LTC", 105, 80_000_000, 0.01, 1.2],
  ["BCH", 460, 60_000_000, 0.1, 1.2],
  ["ATOM", 8.9, 40_000_000, 0.001, 1.5],
  ["NEAR", 6.2, 75_000_000, 0.001, 1.8],
  ["UNI", 13, 45_000_000, 0.001, 1.6],
  ["APT", 11.5, 38_000_000, 0.001, 1.7],
  ["ARB", 0.92, 55_000_000, 0.0001, 1.8],
  ["OP", 2.1, 42_000_000, 0.001, 1.8],
  ["SUI", 4.2, 150_000_000, 0.0001, 2],
  ["INJ", 24, 35_000_000, 0.001, 1.9],
  ["FIL", 5.8, 30_000_000, 0.001, 1.6],
  ["ETC", 28, 33_000_000, 0.01, 1.3],
  ["XLM", 0.44, 48_000_000, 0.00001, 1.4],
  ["HBAR", 0.31, 52_000_000, 0.00001, 1.6],
  ["AAVE", 330, 65_000_000, 0.01, 1.6],
  ["MKR", 1_550, 14_000_000, 1, 1.4],
  ["RUNE", 5.6, 22_000_000, 0.001, 1.9],
  ["ALGO", 0.36, 20_000_000, 0.0001, 1.5],
  ["VET", 0.049, 18_000_000, 0.00001, 1.6],
  ["ICP", 12.4, 26_000_000, 0.001, 1.6],
  ["SAND", 0.66, 17_000_000, 0.0001, 1.8],
  ["MANA", 0.58, 15_000_000, 0.0001, 1.8],
  ["AXS", 7.9, 16_000_000, 0.001, 1.9],
  ["GRT", 0.24, 14_000_000, 0.0001, 1.7],
  ["EGLD", 33, 12_000_000, 0.01, 1.5],
  ["FTM", 1.1, 25_000_000, 0.0001, 1.9],
  ["PEPE", 0.000021, 280_000_000, 0.00000001, 2.2],
  ["SHIB", 0.000024, 120_000_000, 0.00000001, 1.8],
  ["WIF", 2.7, 130_000_000, 0.0001, 2.4],
  ["BONK", 0.000034, 70_000_000, 0.00000001, 2.3],
  ["FET", 2.3, 85_000_000, 0.0001, 2],
  ["RNDR", 7.4, 40_000_000, 0.001, 1.9],
  ["TIA", 6.1, 36_000_000, 0.001, 1.9],
  ["SEI", 0.48, 44_000_000, 0.0001, 2],
  ["STX", 1.9, 28_000_000, 0.001, 1.8],
  ["IMX", 1.7, 19_000_000, 0.001, 1.8],
  ["LDO", 1.9, 27_000_000, 0.001, 1.7],
  ["CRV", 1.1, 31_000_000, 0.001, 1.8],
  ["SNX", 2.4, 12_000_000, 0.001, 1.8],
  ["COMP", 68, 9_000_000, 0.01, 1.6],
  ["ENS", 28, 11_000_000, 0.001, 1.7],
  ["GALA", 0.041, 24_000_000, 0.00001, 2],
  ["CHZ", 0.11, 13_000_000, 0.00001, 1.8],
  ["THETA", 2.2, 10_000_000, 0.001, 1.7],
  ["KAVA", 0.55, 8_000_000, 0.0001, 1.7],
  ["ZEC", 55, 21_000_000, 0.01, 1.7],
  ["DASH", 38, 9_500_000, 0.01, 1.5],
  ["XMR", 190, 17_000_000, 0.01, 1.2],
  ["EOS", 0.78, 11_000_000, 0.0001, 1.5],
];

const COMMODITIES: Row[] = [
  ["XAU", 2_680, 900_000_000, 0.01, 0.35],
  ["XAG", 31.2, 140_000_000, 0.001, 0.6],
  ["CL", 71.5, 85_000_000, 0.01, 0.7],
  ["BZ", 75.2, 60_000_000, 0.01, 0.7],
  ["NATGAS", 3.2, 22_000_000, 0.001, 1.1],
];

const EQUITIES: Row[] = [
  ["NVDA", 142, 120_000_000, 0.01, 0.8],
  ["TSLA", 345, 110_000_000, 0.01, 1],
  ["AAPL", 228, 60_000_000, 0.01, 0.5],
  ["MSFT", 425, 45_000_000, 0.01, 0.5],
  ["SPY", 598, 90_000_000, 0.01, 0.3],
  ["QQQ", 510, 70_000_000, 0.01, 0.4],
];

const out = path.join(__dirname);
const write = (name: string, value: unknown) => fs.writeFileSync(path.join(out, name), `${JSON.stringify(value, null, 1)}\n`);

const decimals = (tick: number) => Math.max(0, Math.round(-Math.log10(tick)));
const step = (price: number) => {
  // Lot step: about 1 USDT of value at most, as a power of ten.
  const exp = Math.floor(Math.log10(Math.max(price, 1e-9))) - 1;
  return Math.min(1, Math.max(1e-8, 10 ** -exp));
};
const priceFilters = (tick: number, price: number) => [
  { filterType: "PRICE_FILTER", minPrice: tick.toFixed(decimals(tick)), maxPrice: "1000000.00000000", tickSize: tick.toFixed(decimals(tick)) },
  { filterType: "LOT_SIZE", minQty: step(price).toFixed(8), maxQty: "9000000.00000000", stepSize: step(price).toFixed(8) },
];

// ---- Universe (anchors for the price model) ------------------------------------------------
const universe: Record<string, { base: string; quote: string; price: number; volumeUsd: number; tick: number; vol: number }> = {};
for (const [base, price, volumeUsd, tick, vol] of [...CRYPTO, ...COMMODITIES, ...EQUITIES]) {
  universe[`${base}USDT`] = { base, quote: "USDT", price, volumeUsd, tick, vol };
}
// Spot-only extras: other quotes (symbol search), and pegged coins the screener skips.
universe.USDCUSDT = { base: "USDC", quote: "USDT", price: 1, volumeUsd: 600_000_000, tick: 0.0001, vol: 0.002 };
universe.FDUSDUSDT = { base: "FDUSD", quote: "USDT", price: 1, volumeUsd: 80_000_000, tick: 0.0001, vol: 0.002 };
universe.ETHBTC = { base: "ETH", quote: "BTC", price: 3_600 / 98_000, volumeUsd: 90_000_000, tick: 0.00001, vol: 0.4 };
universe.BNBBTC = { base: "BNB", quote: "BTC", price: 720 / 98_000, volumeUsd: 12_000_000, tick: 0.000001, vol: 0.4 };
universe.BTCUSDC = { base: "BTC", quote: "USDC", price: 98_000, volumeUsd: 300_000_000, tick: 0.01, vol: 1 };
universe.BTCEUR = { base: "BTC", quote: "EUR", price: 91_000, volumeUsd: 70_000_000, tick: 0.01, vol: 1 };
universe.ETHUSDC = { base: "ETH", quote: "USDC", price: 3_600, volumeUsd: 120_000_000, tick: 0.01, vol: 1.2 };
write("universe.json", universe);

// ---- Spot exchangeInfo ----------------------------------------------------------------------
const spotSymbols = Object.entries(universe)
  .filter(([, u]) => !(COMMODITIES.some((c) => c[0] === u.base) || EQUITIES.some((e) => e[0] === u.base)))
  .map(([symbol, u]) => ({
    symbol,
    status: "TRADING",
    baseAsset: u.base,
    baseAssetPrecision: 8,
    quoteAsset: u.quote,
    quotePrecision: 8,
    quoteAssetPrecision: 8,
    isSpotTradingAllowed: true,
    isMarginTradingAllowed: false,
    permissions: ["SPOT"],
    filters: priceFilters(u.tick, u.price),
  }));
write("spot-exchangeInfo.json", { timezone: "UTC", serverTime: 0, rateLimits: [], exchangeFilters: [], symbols: spotSymbols });

// ---- USD-M futures exchangeInfo -------------------------------------------------------------
const futSymbols = Object.entries(universe)
  .filter(([symbol, u]) => u.quote === "USDT" && !["USDCUSDT", "FDUSDUSDT"].includes(symbol))
  .map(([symbol, u]) => {
    const commodity = COMMODITIES.some((c) => c[0] === u.base);
    const equity = EQUITIES.some((e) => e[0] === u.base);
    return {
      symbol,
      pair: symbol,
      contractType: commodity || equity ? "TRADIFI_PERPETUAL" : "PERPETUAL",
      ...(commodity ? { underlyingType: "COMMODITY" } : equity ? { underlyingType: "EQUITY" } : { underlyingType: "COIN" }),
      status: "TRADING",
      baseAsset: u.base,
      quoteAsset: "USDT",
      marginAsset: "USDT",
      pricePrecision: decimals(u.tick),
      quantityPrecision: 3,
      filters: priceFilters(u.tick, u.price),
    };
  });
write("futures-exchangeInfo.json", { timezone: "UTC", serverTime: 0, rateLimits: [], exchangeFilters: [], assets: [], symbols: futSymbols });

console.log(`universe ${Object.keys(universe).length}, spot ${spotSymbols.length}, futures ${futSymbols.length}`);
