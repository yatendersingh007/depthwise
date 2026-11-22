import { exchangeInfo, parseSymbol } from "../markets";
import type { Assumption } from "./assumptions";
import type { EquityPoint, OpenTrade, Trade } from "./engine";
import { monthlyReturns, type Metrics, type MonthlyRow, type TradeStats } from "./metrics";

/**
 * Shareable read-only reports (strategy-37): a frozen copy of one finished backtest (scorecard,
 * equity, monthly returns, assumptions and the trade log) that the API stores and anyone with the
 * link can open. Built to stay under the API's size limit; parsed defensively on the way back,
 * since a stored report is untrusted input.
 */

export const SNAPSHOT_VERSION = 1;
/** Kept below the API's body limit (backend/src/strategy/reports.ts MAX_REPORT_BYTES). */
export const MAX_SNAPSHOT_BYTES = 400_000;
const MAX_EQUITY_POINTS = 600;
const MAX_TRADES = 2000;

export interface ReportSnapshot {
  v: typeof SNAPSHOT_VERSION;
  title: string;
  kind: "rules" | "script";
  /** Strategy description, if any. */
  description: string;
  symbols: string[];
  /** Timeframe label, e.g. "1H". */
  interval: string;
  /** Unix seconds. */
  createdAt: number;
  assumptions: Assumption[];
  metrics: Metrics;
  capital: number;
  /** [time, value] pairs, downsampled. */
  equity: [number, number][];
  benchmark: [number, number][];
  monthly: MonthlyRow[];
  /** The most recent closed trades (all of them when they fit). */
  trades: Trade[];
  open: OpenTrade[];
  /** Closed trades in the run, to say when the list was cut. */
  totalTrades: number;
  /**
   * The market-data credits of the venues the backtest read, frozen when it was shared, so the
   * report keeps crediting them even after the venue list changes. Older reports have none; the
   * page then derives them from `symbols`.
   */
  sources?: SnapshotSource[];
}

/** One market-data credit on a shared report. */
export interface SnapshotSource {
  /** Venue id, e.g. "binance". */
  id: string;
  /** The credit line, e.g. "Binance public market data". */
  text: string;
  /** Link for the credit (http/https only); "" for none. */
  url: string;
}

/** The credits for a report's symbols, from the venue list this client knows. */
export function sourcesForSymbols(symbols: readonly string[]): SnapshotSource[] {
  const seen = new Map<string, SnapshotSource>();
  for (const s of symbols) {
    if (!s) continue;
    const venue = exchangeInfo(parseSymbol(s).exchange);
    if (!seen.has(venue.id)) seen.set(venue.id, { id: venue.id, text: venue.attribution.text, url: safeUrl(venue.attribution.url) });
  }
  return [...seen.values()];
}

/** An http(s) link, or "" (a stored report is untrusted: no javascript: or data: links). */
const safeUrl = (v: unknown): string => (typeof v === "string" && /^https?:\/\/[^\s]+$/i.test(v) ? v.slice(0, 300) : "");

export interface SnapshotInput {
  title: string;
  kind: "rules" | "script";
  description?: string;
  symbols: readonly string[];
  interval: string;
  assumptions: readonly Assumption[];
  metrics: Metrics;
  capital: number;
  equity: readonly EquityPoint[];
  benchmark: readonly EquityPoint[];
  trades: readonly Trade[];
  open: readonly OpenTrade[];
  now: number;
}

const sig = (n: number) => (Number.isFinite(n) ? Number(n.toPrecision(10)) : n);

/** Every `step`-th point plus the last, keeping the shape of the curve. */
function thin(points: readonly EquityPoint[], max: number): [number, number][] {
  if (points.length === 0) return [];
  const step = Math.max(1, Math.ceil(points.length / max));
  const out: [number, number][] = [];
  for (let i = 0; i < points.length; i += step) out.push([points[i].time, sig(points[i].value)]);
  const last = points[points.length - 1];
  if (out[out.length - 1][0] !== last.time) out.push([last.time, sig(last.value)]);
  return out;
}

const roundTrade = <T extends Trade | OpenTrade>(t: T): T => {
  const out = { ...t } as Record<string, unknown>;
  for (const [k, v] of Object.entries(out)) if (typeof v === "number") out[k] = sig(v);
  return out as T;
};

/** JSON with profit factors of Infinity ("no losses") kept. */
export const encodeSnapshot = (s: ReportSnapshot) => JSON.stringify(s, (_k, v) => (v === Infinity ? "Infinity" : v));

/** Builds a snapshot, dropping the oldest trades until it fits MAX_SNAPSHOT_BYTES. */
export function buildSnapshot(i: SnapshotInput): { snapshot: ReportSnapshot; json: string } {
  const base: Omit<ReportSnapshot, "trades"> = {
    v: SNAPSHOT_VERSION,
    title: i.title.trim().slice(0, 120) || "Strategy report",
    kind: i.kind,
    description: (i.description ?? "").slice(0, 500),
    symbols: [...i.symbols],
    interval: i.interval,
    createdAt: i.now,
    assumptions: i.assumptions.map((a) => ({ ...a })),
    metrics: i.metrics,
    capital: i.capital,
    equity: thin(i.equity, MAX_EQUITY_POINTS),
    benchmark: thin(i.benchmark, MAX_EQUITY_POINTS),
    monthly: monthlyReturns([...i.equity], i.capital),
    open: i.open.map(roundTrade),
    totalTrades: i.trades.length,
    sources: sourcesForSymbols(i.symbols),
  };
  let keep = Math.min(i.trades.length, MAX_TRADES);
  for (;;) {
    const snapshot: ReportSnapshot = { ...base, trades: i.trades.slice(i.trades.length - keep).map(roundTrade) };
    const json = encodeSnapshot(snapshot);
    if (json.length <= MAX_SNAPSHOT_BYTES || keep === 0) return { snapshot, json };
    keep = Math.floor(keep / 2);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v: unknown): v is number | null => v === null || isNum(v);
const isPair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
const pf = (v: unknown) => (v === "Infinity" ? Infinity : v);

const STAT_NUMS = ["trades", "wins", "losses", "grossProfit", "grossLoss", "netProfit", "maxConsecutiveWins", "maxConsecutiveLosses", "largestWin", "largestLoss", "fees"] as const;
const STAT_NULLABLE = ["winRate", "avgTradePct", "expectancy", "avgBarsInTrade"] as const;

function parseStats(v: unknown): TradeStats | null {
  if (!isObj(v)) return null;
  if (!STAT_NUMS.every((k) => isNum(v[k])) || !STAT_NULLABLE.every((k) => numOrNull(v[k]))) return null;
  const profitFactor = pf(v.profitFactor);
  if (!(profitFactor === null || profitFactor === Infinity || isNum(profitFactor))) return null;
  return { ...(v as unknown as TradeStats), profitFactor: profitFactor as number | null, funding: isNum(v.funding) ? v.funding : 0 };
}

const METRIC_NUMS = ["netProfit", "netProfitPct", "maxDrawdown", "maxDrawdownPct", "exposurePct", "trades", "wins", "losses", "openTrades", "openPnl", "closedPnl", "maxConsecutiveWins", "maxConsecutiveLosses", "largestWin", "largestLoss", "fees", "slippage", "buyHoldPct"] as const;
const METRIC_NULLABLE = ["cagrPct", "sharpe", "sortino", "calmar", "winRate", "avgTradePct", "expectancy", "avgBarsInTrade"] as const;

function parseMetrics(v: unknown): Metrics | null {
  if (!isObj(v) || !METRIC_NUMS.every((k) => isNum(v[k])) || !METRIC_NULLABLE.every((k) => numOrNull(v[k]))) return null;
  const profitFactor = pf(v.profitFactor);
  if (!(profitFactor === null || profitFactor === Infinity || isNum(profitFactor))) return null;
  if (!isObj(v.sides)) return null;
  const all = parseStats(v.sides.all);
  const long = parseStats(v.sides.long);
  const short = parseStats(v.sides.short);
  if (!all || !long || !short) return null;
  return {
    ...(v as unknown as Metrics),
    profitFactor: profitFactor as number | null,
    sides: { all, long, short },
    funding: isNum(v.funding) ? v.funding : 0,
    liquidations: isNum(v.liquidations) ? v.liquidations : 0,
    intrabarBars: isNum(v.intrabarBars) ? v.intrabarBars : 0,
  };
}

const str = (v: unknown, max = 500): string | null => (typeof v === "string" ? v.slice(0, max) : null);

function parseTrade(v: unknown, open: boolean): Trade | OpenTrade | null {
  if (!isObj(v)) return null;
  const side = v.side === "long" || v.side === "short" ? v.side : null;
  const symbol = str(v.symbol, 40);
  const entryReason = str(v.entryReason, 200) ?? "";
  const nums = ["entryTime", "entryPrice", "qty", "pnl", "pnlPct", "fees", "bars", "mfePct", "maePct", ...(open ? ["markTime", "markPrice"] : ["exitTime", "exitPrice"])];
  if (!side || !symbol || !nums.every((k) => isNum(v[k]))) return null;
  const funding = isNum(v.funding) ? { funding: v.funding } : {};
  if (open) {
    const o: OpenTrade = {
      symbol,
      side,
      entryTime: v.entryTime as number,
      entryPrice: v.entryPrice as number,
      entryReason,
      qty: v.qty as number,
      markTime: v.markTime as number,
      markPrice: v.markPrice as number,
      pnl: v.pnl as number,
      pnlPct: v.pnlPct as number,
      fees: v.fees as number,
      bars: v.bars as number,
      mfePct: v.mfePct as number,
      maePct: v.maePct as number,
      ...funding,
    };
    return o;
  }
  const reasons = ["signal", "stop", "take", "trail", "liquidation", "end"] as const;
  const exitReason = reasons.find((r) => r === v.exitReason);
  if (!exitReason) return null;
  const note = str(v.exitNote, 200);
  const t: Trade = {
    symbol,
    side,
    entryTime: v.entryTime as number,
    entryPrice: v.entryPrice as number,
    exitTime: v.exitTime as number,
    exitPrice: v.exitPrice as number,
    exitReason,
    entryReason,
    ...(note ? { exitNote: note } : {}),
    qty: v.qty as number,
    pnl: v.pnl as number,
    pnlPct: v.pnlPct as number,
    fees: v.fees as number,
    bars: v.bars as number,
    mfePct: v.mfePct as number,
    maePct: v.maePct as number,
    ...funding,
  };
  return t;
}

/** A stored report back into a snapshot, or null when it is not one this build can show. */
export function parseSnapshot(raw: unknown): ReportSnapshot | null {
  if (!isObj(raw) || raw.v !== SNAPSHOT_VERSION) return null;
  const title = str(raw.title, 120);
  const interval = str(raw.interval, 10);
  const metrics = parseMetrics(raw.metrics);
  if (!title || !interval || !metrics || !isNum(raw.capital) || !isNum(raw.createdAt)) return null;
  if (!Array.isArray(raw.symbols) || !raw.symbols.every((s) => typeof s === "string")) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const assumptions = list(raw.assumptions)
    .filter((a): a is Record<string, unknown> => isObj(a) && typeof a.key === "string" && typeof a.label === "string" && typeof a.value === "string")
    .slice(0, 40)
    .map((a) => ({ key: a.key as Assumption["key"], label: (a.label as string).slice(0, 80), value: (a.value as string).slice(0, 600), ...(a.warn === true ? { warn: true } : {}) }));
  const monthly = list(raw.monthly)
    .filter(
      (m): m is MonthlyRow =>
        isObj(m) && isNum(m.year) && isNum(m.total) && Array.isArray(m.months) && m.months.length === 12 && m.months.every((x) => x === null || isNum(x)),
    )
    .slice(0, 100);
  return {
    v: SNAPSHOT_VERSION,
    title,
    kind: raw.kind === "script" ? "script" : "rules",
    description: str(raw.description) ?? "",
    symbols: (raw.symbols as string[]).slice(0, 8).map((s) => s.slice(0, 40)),
    interval,
    createdAt: raw.createdAt,
    assumptions,
    metrics,
    capital: raw.capital,
    equity: list(raw.equity).filter(isPair),
    benchmark: list(raw.benchmark).filter(isPair),
    monthly,
    trades: list(raw.trades)
      .map((t) => parseTrade(t, false))
      .filter((t): t is Trade => t !== null),
    open: list(raw.open)
      .map((t) => parseTrade(t, true))
      .filter((t): t is OpenTrade => t !== null),
    totalTrades: isNum(raw.totalTrades) ? raw.totalTrades : list(raw.trades).length,
    ...(Array.isArray(raw.sources) ? { sources: parseSources(raw.sources) } : {}),
  };
}

function parseSources(raw: unknown[]): SnapshotSource[] {
  return raw
    .filter(isObj)
    .map((s) => ({ id: str(s.id, 40) ?? "", text: str(s.text, 120) ?? "", url: safeUrl(s.url) }))
    .filter((s) => s.id && s.text)
    .slice(0, 8);
}

/** The credits a shared report shows: the frozen ones, else those of its symbols (older reports). */
export const reportSources = (r: Pick<ReportSnapshot, "symbols" | "sources">): SnapshotSource[] => (r.sources?.length ? r.sources : sourcesForSymbols(r.symbols));

/** [time, value] pairs back to equity points. */
export const pairsToPoints = (pairs: readonly [number, number][]): EquityPoint[] => pairs.map(([time, value]) => ({ time, value }));
