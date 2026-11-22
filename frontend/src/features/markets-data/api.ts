import { useEffect, useState } from "react";
import { ApiError, apiRequest } from "@/lib/api";
import type { Feed } from "@/lib/markets";

/** Mirrors backend/src/providers/data (source.ts, services.ts and each provider's types). */

export interface SourceCredit {
  text: string;
  url: string;
  /** Fixed wording a source requires next to its data (FRED). */
  notice?: string;
}

export interface SourceStatus {
  id: string;
  label: string;
  credit: SourceCredit;
  feed: Feed;
  delaySec: number;
  cacheSec: number;
  use: string;
  enabled: boolean;
  reason?: "disabled" | "no_key";
  needs?: string;
}

export interface Envelope<T> {
  source: string;
  label: string;
  credit: SourceCredit;
  feed: Feed;
  delaySec: number;
  asOf: number;
  fetchedAt: number;
  stale: boolean;
  error?: string;
  data: T;
}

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
  marketCapChange24hPct: number | null;
  btcDominance: number | null;
  ethDominance: number | null;
  stablecoinMarketCap: number | null;
  defiMarketCap: number | null;
  activeCryptocurrencies: number | null;
  top: CoinRow[];
}

export interface VenueDerivs {
  symbol: string;
  venue: string;
  quote: string;
  openInterestUsd: number | null;
  fundingRate: number | null;
  liquidatedLongsUsd: number | null;
  liquidatedShortsUsd: number | null;
}

export interface DerivAggregate {
  base: string;
  venues: VenueDerivs[];
  openInterestUsd: number | null;
  fundingRateWeighted: number | null;
  liquidatedLongsUsd24h: number | null;
  liquidatedShortsUsd24h: number | null;
}

export interface AggregatePoint {
  time: number;
  openInterestUsd: number | null;
  fundingRateWeighted: number | null;
  liquidatedLongsUsd24h: number | null;
  liquidatedShortsUsd24h: number | null;
}

export interface SentimentPoint {
  time: number;
  value: number;
  label: string;
}

export interface Sentiment {
  latest: SentimentPoint | null;
  history: SentimentPoint[];
  nextUpdateSec: number | null;
}

export interface Headline {
  title: string;
  url: string;
  domain: string;
  seenAt: number;
  country: string | null;
}

/** Myfxbook forex news (RSS, non-commercial use only). */
export interface FxNewsItem {
  title: string;
  url: string;
  publishedAt: number;
  summary: string;
}

export type EventImpact = "none" | "low" | "medium" | "high";

/** Myfxbook economic-calendar event (RSS, non-commercial use only). */
export interface CalendarEvent {
  title: string;
  url: string;
  at: number;
  country: string | null;
  impact: EventImpact | null;
  previous: string | null;
  consensus: string | null;
  actual: string | null;
}

export interface SeriesValue {
  id: string;
  label: string;
  unit: string;
  value: number | null;
  prev: number | null;
  change: number | null;
  changePct: number | null;
  date: string | null;
}

export interface FxBoard {
  date: string | null;
  pairs: SeriesValue[];
}
export interface MetalsBoard {
  date: string | null;
  metals: SeriesValue[];
}
export interface YieldBoard {
  date: string | null;
  tenors: SeriesValue[];
  spread10y2y: number | null;
}
export interface SeriesBoard {
  date: string | null;
  series: SeriesValue[];
}

/** One economy's value for one World Bank indicator (backend/src/providers/worldbank). */
export interface WbCell {
  indicator: string;
  value: number | null;
  /** e.g. "2024". */
  year: string | null;
  prev: number | null;
  prevYear: string | null;
}
export interface WorldBankBoard {
  /** Newest year among all values. */
  year: string | null;
  indicators: { id: string; label: string; short: string; unit: "%" }[];
  countries: { code: string; label: string; cells: WbCell[] }[];
}

export interface FactValue {
  value: number;
  end: string;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string;
  filed: string;
}

export interface Metric {
  id: string;
  label: string;
  unit: "USD" | "USD/share" | "shares";
  annual: FactValue | null;
  latest: FactValue | null;
}

export interface Filing {
  form: string;
  filed: string;
  reportDate: string | null;
  description: string | null;
  url: string;
}

export interface Fundamentals {
  ticker: string;
  cik: string;
  name: string;
  industry: string | null;
  fiscalYearEnd: string | null;
  metrics: Metric[];
  filings: Filing[];
  url: string;
}

const get = <T>(path: string, signal?: AbortSignal) => apiRequest<T>(`/api/data${path}`, { signal });
const enc = encodeURIComponent;

export const api = {
  sources: (signal?: AbortSignal) => get<SourceStatus[]>("/sources", signal),
  overview: (signal?: AbortSignal) => get<Envelope<CryptoOverview>>("/crypto/overview", signal),
  aggregate: (base: string, signal?: AbortSignal) => get<Envelope<DerivAggregate>>(`/derivs/aggregate?base=${enc(base)}`, signal),
  aggregateHistory: (base: string, days: number, signal?: AbortSignal) =>
    get<{ source: string; credit: SourceCredit; base: string; points: AggregatePoint[] }>(`/derivs/aggregate/history?base=${enc(base)}&days=${days}`, signal),
  fearGreed: (signal?: AbortSignal) => get<Envelope<Sentiment>>("/sentiment/fear-greed", signal),
  news: (base: string, signal?: AbortSignal) => get<Envelope<Headline[]>>(`/news?base=${enc(base)}`, signal),
  fxNews: (signal?: AbortSignal) => get<Envelope<FxNewsItem[]>>("/fx/news", signal),
  fxCalendar: (signal?: AbortSignal) => get<Envelope<CalendarEvent[]>>("/fx/calendar", signal),
  fx: (signal?: AbortSignal) => get<Envelope<FxBoard>>("/macro/fx", signal),
  metals: (signal?: AbortSignal) => get<Envelope<MetalsBoard>>("/macro/metals", signal),
  yields: (signal?: AbortSignal) => get<Envelope<YieldBoard>>("/macro/yields", signal),
  rates: (signal?: AbortSignal) => get<Envelope<SeriesBoard>>("/macro/rates", signal),
  energy: (signal?: AbortSignal) => get<Envelope<SeriesBoard>>("/macro/energy", signal),
  world: (signal?: AbortSignal) => get<Envelope<WorldBankBoard>>("/macro/world", signal),
  fundamentals: (ticker: string, signal?: AbortSignal) => get<Envelope<Fundamentals>>(`/fundamentals/${enc(ticker)}`, signal),
};

/** True for the answer a switched-off or key-less source gives (the panel is hidden, not an error). */
export function isSourceOff(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 503) return false;
  const code = (err.body as { code?: unknown } | undefined)?.code;
  return code === "source_disabled" || code === "source_no_key";
}

/** A short, user-facing reason for a failed request. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 503 && (err.body as { code?: unknown } | undefined)?.code === "budget_exhausted") return "This source's request budget is used up for now. It refreshes shortly.";
    return err.message;
  }
  if (err instanceof TypeError) return "Can't reach the server. Check your connection.";
  return err instanceof Error ? err.message : "Something went wrong.";
}

// ---- Sources list (shared by every panel) ---------------------------------------------------

export type SourcesState = { status: "loading" } | { status: "ready"; list: SourceStatus[] } | { status: "error" };

let sourcesPromise: Promise<SourceStatus[]> | null = null;
let sourcesAt = 0;
const SOURCES_TTL_MS = 5 * 60_000;

function loadSources(): Promise<SourceStatus[]> {
  if (!sourcesPromise || Date.now() - sourcesAt > SOURCES_TTL_MS) {
    sourcesAt = Date.now();
    sourcesPromise = api.sources();
    sourcesPromise.catch(() => {
      sourcesPromise = null;
    });
  }
  return sourcesPromise;
}

/** Which data sources this server offers (fetched once, refreshed every 5 minutes). Bump `attempt` to ask again. */
export function useDataSources(attempt = 0): SourcesState {
  const [state, setState] = useState<SourcesState>({ status: "loading" });
  useEffect(() => {
    let live = true;
    if (attempt > 0) setState({ status: "loading" });
    loadSources()
      .then((list) => live && setState({ status: "ready", list }))
      .catch(() => live && setState({ status: "error" }));
    return () => {
      live = false;
    };
  }, [attempt]);
  return state;
}

/**
 * Sources whose content is a third party's embed (their script runs in our page). The operator's
 * switch for these must fail closed: without the server's answer, nothing of theirs loads.
 */
export const EMBED_SOURCES: ReadonlySet<string> = new Set(["tradingview"]);

/**
 * Whether a source's panel shows: hidden while the list loads and when the server says the source is
 * off. When the list itself failed, our own panels show (the backend refuses a switched-off source
 * itself, so the panel shows that error), but third-party embeds stay off.
 */
export function sourceShown(state: SourcesState, id: string): boolean {
  if (state.status === "loading") return false;
  if (state.status === "error") return !EMBED_SOURCES.has(id);
  return state.list.find((s) => s.id === id)?.enabled ?? false;
}
