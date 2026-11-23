import { INTERVALS, type Interval } from "../config.js";
import { priceTick, toLevels, toTrade } from "../binance/rest.js";
import {
  binanceProtocol,
  depthStream,
  klineStream,
  liquidationStream,
  markStream,
  tickerStream,
  tradeStream,
} from "../binance/stream.js";
import { BINANCE_FUTURES_REST, BINANCE_FUTURES_WS } from "./config.js";
import { cached, getJson } from "./http.js";
import { Upstream } from "./upstream.js";
import type { Candle, ExchangeAdapter, KlineQuery, Liquidation, MarketSymbol, StreamMessage, Ticker } from "./types.js";

const VENUE = "Binance Futures";
const get = <T>(path: string) => getJson<T>(VENUE, `${BINANCE_FUTURES_REST}${path}`);

/** Order books are served on the "public" route, every other stream on "market". */
const bookStream = new Upstream(binanceProtocol("binance-futures-public", `${BINANCE_FUTURES_WS}/public/stream`));
export const binanceFuturesStream = new Upstream(binanceProtocol("binance-futures", `${BINANCE_FUTURES_WS}/market/stream`));

type RawKline = [number, string, string, string, string, string, ...unknown[]];
const toCandle = (k: RawKline): Candle => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] });
const KLINE_MAX = 1500;

/** Same paging as Binance spot (see binance/rest.ts), against /fapi/v1/klines. */
async function klines(symbol: string, interval: Interval, q: KlineQuery): Promise<Candle[]> {
  const base = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}`;
  const pages: RawKline[][] = [];
  let remaining = q.limit;
  if (q.startTime != null) {
    let start = q.startTime;
    while (remaining > 0) {
      const n = Math.min(KLINE_MAX, remaining);
      const raw = await get<RawKline[]>(`${base}&limit=${n}&startTime=${start}${q.endTime != null ? `&endTime=${q.endTime}` : ""}`);
      if (raw.length === 0) break;
      pages.push(raw);
      remaining -= raw.length;
      if (raw.length < n) break;
      start = raw[raw.length - 1][0] + 1;
    }
    return pages.flat().map(toCandle);
  }
  let endTime = q.endTime;
  while (remaining > 0) {
    const n = Math.min(KLINE_MAX, remaining);
    const raw = await get<RawKline[]>(`${base}&limit=${n}${endTime != null ? `&endTime=${endTime}` : ""}`);
    if (raw.length === 0) break;
    pages.unshift(raw);
    remaining -= raw.length;
    if (raw.length < n) break;
    endTime = raw[0][0] - 1;
  }
  return pages.flat().map(toCandle);
}

/**
 * Display names of the commodity "TradFi" perpetuals Binance lists next to its crypto perpetuals
 * (contractType TRADIFI_PERPETUAL, underlyingType COMMODITY). They track the spot commodity in USDT;
 * names say "perpetual" so nobody reads them as an interbank spot quote. Commodities missing here
 * still list, under their own symbol.
 */
export const TRADFI_COMMODITY_NAMES: Readonly<Record<string, string>> = {
  XAUUSDT: "Gold (XAU/USD) perpetual",
  XAGUSDT: "Silver (XAG/USD) perpetual",
  XPTUSDT: "Platinum (XPT/USD) perpetual",
  XPDUSDT: "Palladium (XPD/USD) perpetual",
  COPPERUSDT: "Copper perpetual",
  CLUSDT: "WTI crude oil perpetual",
  BZUSDT: "Brent crude oil perpetual",
  NATGASUSDT: "Natural gas perpetual",
};

/**
 * Funds among the TradFi equity perpetuals (an explicit list: Binance's listing does not say which
 * underlyings are funds). They list as "etf"; every other equity contract lists as "stock".
 */
export const TRADFI_ETFS: ReadonlySet<string> = new Set([
  "SPY", "QQQ", "IWM", "DIA", "SOXL", "SOXS", "TQQQ", "SQQQ", "GDX", "XLE", "SMH", "SOXX", "EWZ", "EWZS", "EWJ", "EWY", "EWT", "EIDO",
  "UVXY", "TLT", "TMF", "TBT", "TZA", "XBI", "IGV", "URNM", "KORU", "BITO", "IBIT", "NVDL", "TSLL", "MSTU", "AMDL", "CRML", "KODEX200",
]);

/**
 * Display names of the best-known TradFi equity perpetuals ("NVIDIA perpetual"). Contracts missing
 * here list as "<ticker> perpetual". Names say "perpetual" so nobody reads them as an exchange
 * listing of the share itself.
 */
export const TRADFI_EQUITY_NAMES: Readonly<Record<string, string>> = {
  NVDA: "NVIDIA", AAPL: "Apple", MSFT: "Microsoft", AMZN: "Amazon", GOOGL: "Alphabet", META: "Meta Platforms", TSLA: "Tesla",
  AVGO: "Broadcom", AMD: "AMD", INTC: "Intel", TSM: "TSMC", MU: "Micron", QCOM: "Qualcomm", ORCL: "Oracle", NFLX: "Netflix",
  PLTR: "Palantir", COIN: "Coinbase", HOOD: "Robinhood", MSTR: "Strategy (MicroStrategy)", CRCL: "Circle", BABA: "Alibaba",
  DIS: "Disney", UBER: "Uber", CSCO: "Cisco", HD: "Home Depot", WMT: "Walmart", JPM: "JPMorgan Chase", V: "Visa",
  BRKB: "Berkshire Hathaway B", LLY: "Eli Lilly", NVO: "Novo Nordisk", ARM: "Arm Holdings", ASML: "ASML", IBM: "IBM",
  DELL: "Dell", CRM: "Salesforce", ADBE: "Adobe", AMAT: "Applied Materials", CRWD: "CrowdStrike", COST: "Costco", EBAY: "eBay",
  GME: "GameStop", AMC: "AMC Entertainment", SMCI: "Super Micro Computer", SONY: "Sony", PYPL: "PayPal", GS: "Goldman Sachs",
  KO: "Coca-Cola", SHOP: "Shopify", SNOW: "Snowflake", RDDT: "Reddit", MRNA: "Moderna", PFE: "Pfizer", JNJ: "Johnson & Johnson",
  XOM: "Exxon Mobil", MCD: "McDonald's", NKE: "Nike", BAC: "Bank of America", UNH: "UnitedHealth", ABBV: "AbbVie", MRK: "Merck",
  PDD: "PDD Holdings", NIO: "NIO", RIVN: "Rivian", SOFI: "SoFi", MARA: "MARA Holdings", IONQ: "IonQ", APP: "AppLovin",
  PANW: "Palo Alto Networks", NET: "Cloudflare", DDOG: "Datadog", MELI: "MercadoLibre", SAMSUNG: "Samsung Electronics",
  SKHYNIX: "SK hynix", HYUNDAI: "Hyundai Motor", TENCENT: "Tencent", MEITUAN: "Meituan", BYD: "BYD",
  SPY: "SPDR S&P 500 ETF", QQQ: "Invesco QQQ ETF", IWM: "iShares Russell 2000 ETF", SOXL: "Direxion Semiconductor Bull 3x",
  SOXS: "Direxion Semiconductor Bear 3x", TQQQ: "ProShares UltraPro QQQ", SQQQ: "ProShares UltraPro Short QQQ",
  GDX: "VanEck Gold Miners ETF", XLE: "Energy Select Sector SPDR", SMH: "VanEck Semiconductor ETF", SOXX: "iShares Semiconductor ETF",
  EWZ: "iShares MSCI Brazil ETF", EWJ: "iShares MSCI Japan ETF", EWY: "iShares MSCI South Korea ETF", EWT: "iShares MSCI Taiwan ETF",
  UVXY: "ProShares Ultra VIX Short-Term", IBIT: "iShares Bitcoin Trust", XBI: "SPDR S&P Biotech ETF",
};

interface RawFuturesSymbol {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  status: string;
  contractType: string;
  underlyingType?: string;
  filters?: { filterType: string; tickSize?: string }[];
}

/** TradFi equity underlyings Binance lists (US, Korean, Hong Kong and Chinese shares and funds); PREMARKET (pre-IPO) is left out. */
const EQUITY_UNDERLYINGS: ReadonlySet<string> = new Set(["EQUITY", "KR_EQUITY", "HK_EQUITY", "CN_EQUITY"]);

/** The asset class and name a TradFi perpetual lists with, or null for one that is not listed (pre-IPO, FX). */
export function tradfiListing(s: Pick<RawFuturesSymbol, "symbol" | "baseAsset" | "underlyingType">): { assetClass: "commodity" | "stock" | "etf"; name: string } | null {
  if (s.underlyingType === "COMMODITY") return { assetClass: "commodity", name: TRADFI_COMMODITY_NAMES[s.symbol] ?? `${s.baseAsset} perpetual` };
  if (!s.underlyingType || !EQUITY_UNDERLYINGS.has(s.underlyingType)) return null;
  const known = TRADFI_EQUITY_NAMES[s.baseAsset];
  return { assetClass: TRADFI_ETFS.has(s.baseAsset) ? "etf" : "stock", name: `${known ?? s.baseAsset} perpetual` };
}

/**
 * Crypto perpetuals plus the TradFi perpetuals Binance lists beside them (contractType
 * TRADIFI_PERPETUAL): commodities (gold, silver, oil...) and equities and funds (NVDA, AAPL, SPY,
 * QQQ...), each with its asset class and a "perpetual" name. Pre-IPO contracts, the FX one and
 * anything not TRADING (e.g. SETTLING) are left out.
 */
export function listFuturesSymbols(raw: readonly RawFuturesSymbol[]): MarketSymbol[] {
  const out: MarketSymbol[] = [];
  for (const s of raw) {
    if (s.status !== "TRADING") continue;
    const tradfi = s.contractType === "TRADIFI_PERPETUAL" ? tradfiListing(s) : null;
    if (s.contractType !== "PERPETUAL" && !tradfi) continue;
    out.push({
      symbol: s.symbol,
      baseAsset: s.baseAsset,
      quoteAsset: s.quoteAsset,
      exchange: "binance",
      market: "perp",
      native: s.symbol,
      tickSize: priceTick(s.filters),
      ...(tradfi ?? {}),
    });
  }
  return out;
}

const symbols = cached(60 * 60_000, async (): Promise<MarketSymbol[]> => {
  const info = await get<{ symbols: RawFuturesSymbol[] }>("/fapi/v1/exchangeInfo");
  return listFuturesSymbols(info.symbols);
});

interface Raw24h {
  symbol: string;
  lastPrice: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
}

export const toFuturesTicker = (t: Raw24h): Ticker => ({
  symbol: t.symbol,
  price: +t.lastPrice,
  open: +t.openPrice,
  high: +t.highPrice,
  low: +t.lowPrice,
  changePct: +t.priceChangePercent,
  quoteVolume: +t.quoteVolume,
});

const allTickers = cached(3000, async () => (await get<Raw24h[]>("/fapi/v1/ticker/24hr")).map(toFuturesTicker));

const DEPTH_LIMITS = [5, 10, 20, 50, 100, 500, 1000];

export const binanceFutures: ExchangeAdapter = {
  exchange: "binance",
  market: "perp",
  label: "Binance USD-M",
  intervals: INTERVALS,
  klines,
  symbols,
  async tickers(list) {
    if (list.length === 0) return [];
    const want = new Set(list);
    return (await allTickers()).filter((t) => want.has(t.symbol));
  },
  async depth(symbol, limit) {
    const n = DEPTH_LIMITS.find((x) => x >= limit) ?? 1000;
    const raw = await get<{ bids: [string, string][]; asks: [string, string][] }>(`/fapi/v1/depth?symbol=${symbol}&limit=${n}`);
    return { bids: toLevels(raw.bids), asks: toLevels(raw.asks) };
  },
  async trades(symbol, limit) {
    const raw = await get<{ a: number; p: string; q: string; T: number; m: boolean }[]>(`/fapi/v1/aggTrades?symbol=${symbol}&limit=${Math.min(limit, 1000)}`);
    return raw.map(toTrade);
  },
  topic(channel, symbol, interval) {
    const topic =
      channel === "kline" && interval
        ? klineStream(symbol, interval)
        : channel === "ticker"
          ? tickerStream(symbol)
          : channel === "depth"
            ? depthStream(symbol)
            : channel === "trades"
              ? tradeStream(symbol)
              : channel === "mark"
                ? markStream(symbol)
                : channel === "liquidations"
                  ? liquidationStream(symbol)
                  : null;
    return topic ? { source: channel === "depth" ? bookStream : binanceFuturesStream, topic } : null;
  },
};

// ---- Derivatives data (USD-M perpetuals) ------------------------------------------

/** Periods Binance keeps open-interest and ratio statistics for (last 30 days only). */
export const STAT_PERIODS = ["5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d"] as const;
export type StatPeriod = (typeof STAT_PERIODS)[number];
export const isStatPeriod = (v: unknown): v is StatPeriod => typeof v === "string" && (STAT_PERIODS as readonly string[]).includes(v);

export interface PremiumIndex {
  symbol: string;
  markPrice: number;
  indexPrice: number;
  fundingRate: number;
  interestRate: number;
  nextFundingTime: number;
  time: number;
}

export interface FundingPoint {
  time: number;
  rate: number;
  markPrice: number | null;
}

export interface OpenInterestPoint {
  time: number;
  /** Contracts = base asset units. */
  openInterest: number;
  /** In the quote asset. */
  value: number;
}

export interface RatioPoint {
  time: number;
  ratio: number;
  /** Fractions that sum to 1. */
  long: number;
  short: number;
}

export interface TakerPoint {
  time: number;
  ratio: number;
  buyVolume: number;
  sellVolume: number;
}

type RawPremium = { symbol: string; markPrice: string; indexPrice: string; lastFundingRate: string; interestRate: string; nextFundingTime: number; time: number };

export const toPremiumIndex = (r: RawPremium): PremiumIndex => ({
  symbol: r.symbol,
  markPrice: +r.markPrice,
  indexPrice: +r.indexPrice,
  fundingRate: +r.lastFundingRate,
  interestRate: +r.interestRate,
  nextFundingTime: +r.nextFundingTime,
  time: +r.time,
});

export async function premiumIndex(symbol: string): Promise<PremiumIndex> {
  return toPremiumIndex(await get<RawPremium>(`/fapi/v1/premiumIndex?symbol=${symbol}`));
}

export const toFundingPoint = (r: { fundingTime: number; fundingRate: string; markPrice?: string }): FundingPoint => ({
  time: +r.fundingTime,
  rate: +r.fundingRate,
  markPrice: r.markPrice ? +r.markPrice || null : null,
});

const range = (startTime?: number, endTime?: number) =>
  `${startTime != null ? `&startTime=${startTime}` : ""}${endTime != null ? `&endTime=${endTime}` : ""}`;

/** Settled funding rates, oldest first. */
export async function fundingHistory(symbol: string, limit: number, startTime?: number, endTime?: number): Promise<FundingPoint[]> {
  const raw = await get<{ fundingTime: number; fundingRate: string; markPrice?: string }[]>(
    `/fapi/v1/fundingRate?symbol=${symbol}&limit=${limit}${range(startTime, endTime)}`,
  );
  return raw.map(toFundingPoint).sort((a, b) => a.time - b.time);
}

/** Binance's default funding interval; /fapi/v1/fundingInfo lists only the perps that differ. */
export const DEFAULT_FUNDING_INTERVAL_HOURS = 8;
const FUNDING_INFO_TTL_MS = 60 * 60_000;
let fundingInfo: { at: number; hours: Map<string, number> } | null = null;

/** The hours per funding interval from /fapi/v1/fundingInfo rows (the default when absent). */
export function fundingIntervalFrom(rows: readonly { symbol: string; fundingIntervalHours: number | string }[], symbol: string): number {
  const row = rows.find((r) => r.symbol === symbol);
  const hours = row ? Number(row.fundingIntervalHours) : NaN;
  return Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_FUNDING_INTERVAL_HOURS;
}

/**
 * How often `symbol`'s funding settles, in hours (Binance moves some perps to 4h or 1h). The list
 * is cached for an hour; when it can't be read, the 8h default is returned.
 */
export async function fundingIntervalHours(symbol: string): Promise<number> {
  if (!fundingInfo || Date.now() - fundingInfo.at > FUNDING_INFO_TTL_MS) {
    try {
      const rows = await get<{ symbol: string; fundingIntervalHours: number }[]>("/fapi/v1/fundingInfo");
      fundingInfo = { at: Date.now(), hours: new Map(rows.map((r) => [r.symbol, fundingIntervalFrom([r], r.symbol)])) };
    } catch {
      return fundingInfo?.hours.get(symbol) ?? DEFAULT_FUNDING_INTERVAL_HOURS;
    }
  }
  return fundingInfo.hours.get(symbol) ?? DEFAULT_FUNDING_INTERVAL_HOURS;
}

export async function openInterest(symbol: string): Promise<{ openInterest: number; time: number }> {
  const r = await get<{ openInterest: string; time: number }>(`/fapi/v1/openInterest?symbol=${symbol}`);
  return { openInterest: +r.openInterest, time: +r.time };
}

export const toOpenInterestPoint = (r: { sumOpenInterest: string; sumOpenInterestValue: string; timestamp: number }): OpenInterestPoint => ({
  time: +r.timestamp,
  openInterest: +r.sumOpenInterest,
  value: +r.sumOpenInterestValue,
});

export async function openInterestHistory(symbol: string, period: StatPeriod, limit: number, startTime?: number, endTime?: number) {
  const raw = await get<{ sumOpenInterest: string; sumOpenInterestValue: string; timestamp: number }[]>(
    `/futures/data/openInterestHist?symbol=${symbol}&period=${period}&limit=${limit}${range(startTime, endTime)}`,
  );
  return raw.map(toOpenInterestPoint).sort((a, b) => a.time - b.time);
}

export const toRatioPoint = (r: { longShortRatio: string; longAccount?: string; shortAccount?: string; longPosition?: string; shortPosition?: string; timestamp: number }): RatioPoint => ({
  time: +r.timestamp,
  ratio: +r.longShortRatio,
  long: +(r.longAccount ?? r.longPosition ?? 0),
  short: +(r.shortAccount ?? r.shortPosition ?? 0),
});

/** "accounts" = all accounts' long/short ratio; "top" = top traders by position. */
export async function longShortHistory(symbol: string, period: StatPeriod, limit: number, kind: "accounts" | "top" = "accounts") {
  const path = kind === "top" ? "topLongShortPositionRatio" : "globalLongShortAccountRatio";
  const raw = await get<Parameters<typeof toRatioPoint>[0][]>(`/futures/data/${path}?symbol=${symbol}&period=${period}&limit=${limit}`);
  return raw.map(toRatioPoint).sort((a, b) => a.time - b.time);
}

export async function takerHistory(symbol: string, period: StatPeriod, limit: number): Promise<TakerPoint[]> {
  const raw = await get<{ buySellRatio: string; buyVol: string; sellVol: string; timestamp: number }[]>(
    `/futures/data/takerlongshortRatio?symbol=${symbol}&period=${period}&limit=${limit}`,
  );
  return raw
    .map((r) => ({ time: +r.timestamp, ratio: +r.buySellRatio, buyVolume: +r.buyVol, sellVolume: +r.sellVol }))
    .sort((a, b) => a.time - b.time);
}

// ---- Recent liquidations ------------------------------------------------------------
// Binance has no public REST history of liquidations, so once someone asks for it the
// server keeps the all-market liquidation stream open and remembers the latest ones.

const LIQ_BUFFER = 300;
const liquidations: Liquidation[] = [];
let liquidationFeed = false;

export function ensureLiquidationFeed() {
  if (liquidationFeed) return;
  liquidationFeed = true;
  const topic = liquidationStream("ALL");
  binanceFuturesStream.on("message", (msg: StreamMessage) => {
    if (msg.type !== "liquidations" || msg.stream !== topic) return;
    liquidations.push(...msg.liquidations);
    if (liquidations.length > LIQ_BUFFER) liquidations.splice(0, liquidations.length - LIQ_BUFFER);
  });
  binanceFuturesStream.subscribe(topic);
}

/** Newest first; `symbol` filters to one market. */
export function recentLiquidations(symbol: string | null, limit: number): Liquidation[] {
  const list = symbol ? liquidations.filter((l) => l.symbol === symbol) : liquidations;
  return list.slice(-limit).reverse();
}

export const liquidationFeedStatus = () => binanceFuturesStream.status;
