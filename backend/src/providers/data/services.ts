import type { DatabaseSync } from "node:sqlite";
import { CmcProvider, CMC } from "../cmc/index.js";
import { COINALYZE, CoinalyzeProvider, startCoinalyzeRecorder } from "../coinalyze/index.js";
import { EIA, EiaProvider } from "../eia/index.js";
import { FEAR_GREED, FearGreedProvider } from "../feargreed/index.js";
import { FRANKFURTER, FrankfurterProvider } from "../frankfurter/index.js";
import { FRED, FredProvider } from "../fred/index.js";
import { GDELT, GdeltProvider } from "../gdelt/index.js";
import { METALS, MetalsProvider } from "../metals/index.js";
import { MYFXBOOK, MyfxbookProvider } from "../myfxbook/index.js";
import { SEC, SecProvider } from "../sec/index.js";
import { TREASURY, TreasuryProvider } from "../treasury/index.js";
import { WORLD_BANK, WorldBankProvider } from "../worldbank/index.js";
import { snapshotStore } from "../candleCache.js";
import { availability, type DataSourceInfo, type ProviderDeps } from "./source.js";

/**
 * TradingView's free embeddable widgets (data-step-W). Nothing is fetched by this server: the
 * browser loads TradingView's script, which shows TradingView's own licensed (delayed) data in its
 * own branded frame. Listed here so DISABLED_SOURCES=tradingview turns the widget view off too.
 */
export const TRADINGVIEW_WIDGETS: DataSourceInfo = {
  id: "tradingview",
  label: "TradingView widgets",
  credit: { text: "Delayed · Data by TradingView", url: "https://www.tradingview.com/" },
  feed: "delayed",
  delaySec: 15 * 60,
  ttlMs: 0,
  budget: { name: "TradingView widgets", limits: {} },
  use: "Embedded charts for Indian (NSE/BSE) and US/global markets and the economic calendar",
};

/** Every Tier 0 data source, in display order. */
export const DATA_SOURCES: readonly DataSourceInfo[] = [CMC, COINALYZE, FEAR_GREED, GDELT, MYFXBOOK, FRANKFURTER, METALS, TREASURY, FRED, EIA, WORLD_BANK, SEC, TRADINGVIEW_WIDGETS];

export interface SourceStatus {
  id: string;
  label: string;
  credit: DataSourceInfo["credit"];
  feed: DataSourceInfo["feed"];
  delaySec: number;
  /** Seconds the server keeps an answer. */
  cacheSec: number;
  use: string;
  enabled: boolean;
  /** Why it is off: switched off by the operator, or its key is missing. */
  reason?: "disabled" | "no_key";
  /** The env var it needs (only named when that is why it is off). */
  needs?: string;
}

export function sourceStatuses(): SourceStatus[] {
  return DATA_SOURCES.map((s) => {
    const a = availability(s);
    return {
      id: s.id,
      label: s.label,
      credit: s.credit,
      feed: s.feed,
      delaySec: s.delaySec,
      cacheSec: Math.round(s.ttlMs / 1000),
      use: s.use,
      enabled: a.enabled,
      ...(a.enabled ? {} : { reason: a.reason, ...(a.reason === "no_key" && s.envKey ? { needs: s.envKey } : {}) }),
    };
  });
}

/** One instance of every provider: shared caches, budgets and the GDELT queue. */
export interface DataServices {
  cmc: CmcProvider;
  coinalyze: CoinalyzeProvider;
  fearGreed: FearGreedProvider;
  gdelt: GdeltProvider;
  myfxbook: MyfxbookProvider;
  fx: FrankfurterProvider;
  metals: MetalsProvider;
  treasury: TreasuryProvider;
  fred: FredProvider;
  eia: EiaProvider;
  worldBank: WorldBankProvider;
  sec: SecProvider;
}

export function createDataServices(deps: ProviderDeps = {}): DataServices {
  return {
    cmc: new CmcProvider(deps),
    coinalyze: new CoinalyzeProvider(deps),
    fearGreed: new FearGreedProvider(deps),
    gdelt: new GdeltProvider(deps),
    myfxbook: new MyfxbookProvider(deps),
    fx: new FrankfurterProvider(deps),
    metals: new MetalsProvider(deps),
    treasury: new TreasuryProvider(deps),
    fred: new FredProvider(deps),
    eia: new EiaProvider(deps),
    worldBank: new WorldBankProvider(deps),
    sec: new SecProvider(deps),
  };
}

const perDb = new WeakMap<DatabaseSync, DataServices>();

/** The app's providers, snapshotting into this database's market_snapshots table. */
export function dataServicesFor(db: DatabaseSync): DataServices {
  let s = perDb.get(db);
  if (!s) perDb.set(db, (s = createDataServices({ snapshots: snapshotStore(db) })));
  return s;
}

/** Background jobs (the Coinalyze snapshot recorder). Returns a stop function. */
export function startDataJobs(db: DatabaseSync): () => void {
  return startCoinalyzeRecorder(dataServicesFor(db).coinalyze);
}
