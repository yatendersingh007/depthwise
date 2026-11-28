import { UpstreamError } from "../../exchanges/http.js";
import { SOURCE_LIMITS, type RateBudget } from "../budget.js";
import {
  assertAvailable,
  budgetOf,
  envValue,
  fetchJson,
  num,
  minuteLimited,
  quotaUsedUp,
  SourceCache,
  type Cached,
  type DataSourceInfo,
  type ProviderDeps,
} from "../data/source.js";

/**
 * CoinMarketCap Basic (data-t0-cmc): total crypto market cap, dominance and the top 100 by market
 * cap. The free Basic key has 15k credits a month (about 500 a day) and 50 calls a minute; the
 * server refreshes both calls every 10 minutes at most (about 290 credits a day whatever the
 * number of users). Without CMC_API_KEY the source is off and the panel is hidden.
 */
export const CMC: DataSourceInfo = {
  id: "cmc",
  label: "CoinMarketCap",
  credit: { text: "Crypto market data: CoinMarketCap", url: "https://coinmarketcap.com/" },
  feed: "delayed",
  delaySec: 60,
  ttlMs: 10 * 60_000,
  budget: { name: "CoinMarketCap", limits: { ...SOURCE_LIMITS.cmc, perMinute: 50 } },
  envKey: "CMC_API_KEY",
  use: "Total crypto market cap, BTC and ETH dominance, top 100 coins",
};

const BASE = "https://pro-api.coinmarketcap.com";
export const TOP_LIMIT = 100;
/**
 * CMC error codes that mean the plan's quota is spent: 1009 daily, 1010 monthly, 1011 per-IP. All
 * pause the source until the next UTC day (HTTP 402 does the same).
 */
export const QUOTA_CODES = [1009, 1010, 1011] as const;
/**
 * 1008 is the per-minute plan limit: the source pauses for one minute only (as does an HTTP 429
 * with no quota code), so one burst never switches CoinMarketCap off for the day.
 */
export const MINUTE_CODES = [1008] as const;

export interface CoinRow {
  rank: number;
  symbol: string;
  name: string;
  price: number | null;
  marketCap: number | null;
  volume24h: number | null;
  change24hPct: number | null;
}

export interface CryptoOverview {
  totalMarketCap: number | null;
  totalVolume24h: number | null;
  /** Percent change of the total market cap over 24 hours. */
  marketCapChange24hPct: number | null;
  /** Percent of the total market cap. */
  btcDominance: number | null;
  ethDominance: number | null;
  stablecoinMarketCap: number | null;
  defiMarketCap: number | null;
  activeCryptocurrencies: number | null;
  top: CoinRow[];
}

interface CmcStatus {
  timestamp?: string;
  error_code?: number;
  error_message?: string | null;
}

interface GlobalResponse {
  status?: CmcStatus;
  data?: {
    btc_dominance?: number;
    eth_dominance?: number;
    active_cryptocurrencies?: number;
    last_updated?: string;
    quote?: {
      USD?: {
        total_market_cap?: number;
        total_volume_24h?: number;
        total_market_cap_yesterday_percentage_change?: number;
        stablecoin_market_cap?: number;
        defi_market_cap?: number;
        last_updated?: string;
      };
    };
  };
}

interface ListingsResponse {
  status?: CmcStatus;
  data?: {
    name?: string;
    symbol?: string;
    cmc_rank?: number;
    quote?: { USD?: { price?: number; market_cap?: number; volume_24h?: number; percent_change_24h?: number } };
  }[];
}

/** The overview from CMC's two answers. Missing fields become null; the top list is ordered by rank. */
export function parseOverview(global: GlobalResponse, listings: ListingsResponse): CryptoOverview {
  const g = global.data ?? {};
  const usd = g.quote?.USD ?? {};
  const top: CoinRow[] = (listings.data ?? [])
    .filter((c) => typeof c.symbol === "string" && typeof c.name === "string" && num(c.cmc_rank) != null)
    .map((c) => ({
      rank: num(c.cmc_rank)!,
      symbol: c.symbol!,
      name: c.name!,
      price: num(c.quote?.USD?.price),
      marketCap: num(c.quote?.USD?.market_cap),
      volume24h: num(c.quote?.USD?.volume_24h),
      change24hPct: num(c.quote?.USD?.percent_change_24h),
    }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, TOP_LIMIT);
  return {
    totalMarketCap: num(usd.total_market_cap),
    totalVolume24h: num(usd.total_volume_24h),
    marketCapChange24hPct: num(usd.total_market_cap_yesterday_percentage_change),
    btcDominance: num(g.btc_dominance),
    ethDominance: num(g.eth_dominance),
    stablecoinMarketCap: num(usd.stablecoin_market_cap),
    defiMarketCap: num(usd.defi_market_cap),
    activeCryptocurrencies: num(g.active_cryptocurrencies),
    top,
  };
}

/** A CMC body that reports an error in `status` (CMC also uses HTTP status codes, handled in fetchText). */
function checkStatus(status: CmcStatus | undefined, budget: RateBudget, now: () => number) {
  if (status?.error_code && (QUOTA_CODES as readonly number[]).includes(status.error_code)) throw quotaUsedUp(CMC.label, budget, now());
  if (status?.error_code && (MINUTE_CODES as readonly number[]).includes(status.error_code)) throw minuteLimited(CMC.label, budget, now());
  if (status?.error_code) throw new UpstreamError(CMC.label, 502, `CoinMarketCap: ${status.error_message ?? `error ${status.error_code}`}`);
}

export class CmcProvider {
  readonly info = CMC;
  private cache: SourceCache<CryptoOverview>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.cache = new SourceCache({
      ttlMs: CMC.ttlMs,
      now: deps.now,
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: CMC.id, kind: "overview", minIntervalMs: 60 * 60_000 } : undefined,
    });
  }

  async overview(): Promise<Cached<CryptoOverview>> {
    assertAvailable(CMC);
    return this.cache.get("global", async () => {
      const budget = budgetOf(CMC, this.deps);
      const opts = { fetch: this.deps.fetch, now: this.deps.now, budget, quotaCodes: QUOTA_CODES, minuteCodes: MINUTE_CODES, headers: { "X-CMC_PRO_API_KEY": envValue("CMC_API_KEY") ?? "" } };
      // listings/latest costs 1 credit per 200 coins, global-metrics 1: two credits per refresh.
      const [global, listings] = await Promise.all([
        fetchJson<GlobalResponse>(CMC.label, `${BASE}/v1/global-metrics/quotes/latest?convert=USD`, opts),
        fetchJson<ListingsResponse>(CMC.label, `${BASE}/v1/cryptocurrency/listings/latest?start=1&limit=${TOP_LIMIT}&convert=USD&sort=market_cap`, opts),
      ]);
      const now = this.deps.now ?? Date.now;
      checkStatus(global.status, budget, now);
      checkStatus(listings.status, budget, now);
      const at = Date.parse(global.data?.quote?.USD?.last_updated ?? global.data?.last_updated ?? global.status?.timestamp ?? "");
      return { data: parseOverview(global, listings), asOf: Number.isFinite(at) ? at : undefined };
    });
  }
}
