import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import type { Candle } from "../binance/rest.js";
import { isUnservedSymbol, parseMarketRef } from "../exchanges/symbols.js";
import type { MarketData } from "./marketData.js";
import { runBacktest } from "./quant/backtest.js";
import { atr, bollinger, ema, macd, rsi, sma, stochRsi, vwap, type Series } from "./quant/indicators.js";
import {
  alertProposalSchema,
  drawingProposalSchema,
  intervalSchema,
  strategySpecSchema,
  symbolSchema,
  type AlertProposal,
  type DrawingProposal,
  type StrategySpec,
} from "./schemas.js";

/**
 * The analyst's tools. Every number the model may quote comes from one of these handlers, which
 * read Binance through MarketData and compute with the same math as the chart. Results are compact
 * JSON strings; `summary` is a one-line description for the UI's tool activity chips.
 */

export type Proposal = { kind: "alert"; data: AlertProposal } | { kind: "strategy"; data: StrategySpec } | { kind: "drawings"; data: DrawingProposal };

export interface ToolOutcome {
  content: string;
  summary: string;
  isError?: boolean;
  proposal?: Proposal;
}

export interface ToolDeps {
  market: MarketData;
}

interface ToolSpec<S extends z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run(input: z.output<S>, deps: ToolDeps): Promise<Omit<ToolOutcome, "isError">>;
}

const tool = <S extends z.ZodType>(spec: ToolSpec<S>) => spec;

/** 8 significant digits keeps prices exact enough while saving tokens. */
const r = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Number(n.toPrecision(8)));
const iso = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16) + "Z";
const pctChange = (from: number, to: number) => (from === 0 ? null : r(((to - from) / from) * 100));

/**
 * Where a tool's numbers came from and how fresh they are (data-lic-2b). Every market-data result
 * carries it, and anything that is not live gets an explicit instruction, so the analyst can never
 * present a delayed, end-of-day or closed-market value as live.
 */
export function dataStamp(market: MarketData, symbol: string) {
  const s = market.feed?.(symbol) ?? { source: "binance", feed: "live" as const, delaySec: 0, asOf: Date.now() };
  const lag =
    s.feed === "delayed"
      ? `delayed ${Math.max(1, Math.round(s.delaySec / 60))} min`
      : s.feed === "eod"
        ? "end-of-day values"
        : s.feed === "daily_ref"
          ? "a once-a-day reference rate"
          : s.feed === "annual"
            ? "annual statistics"
            : s.feed === "closed"
              ? "from a closed market"
              : null;
  return {
    source: s.source,
    feed: s.feed,
    delaySec: s.delaySec,
    asOf: new Date(s.asOf).toISOString(),
    ...(lag ? { warning: `Not live: ${lag}. Say so whenever you quote these numbers.` } : {}),
  };
}

/** Sends candles as CSV: far fewer tokens than JSON objects. */
export function candlesCsv(candles: readonly Candle[]) {
  const rows = candles.map((c) => [iso(c.time), r(c.open), r(c.high), r(c.low), r(c.close), r(c.volume)].join(","));
  return ["time_utc,open,high,low,close,volume", ...rows].join("\n");
}

export function candleStats(candles: readonly Candle[]) {
  if (candles.length === 0) return null;
  const first = candles[0];
  const last = candles[candles.length - 1];
  let high = first;
  let low = first;
  let volume = 0;
  for (const c of candles) {
    if (c.high > high.high) high = c;
    if (c.low < low.low) low = c;
    volume += c.volume;
  }
  return {
    bars: candles.length,
    from: iso(first.time),
    to: iso(last.time),
    open: r(first.open),
    close: r(last.close),
    changePct: pctChange(first.open, last.close),
    high: r(high.high),
    highAt: iso(high.time),
    low: r(low.low),
    lowAt: iso(low.time),
    rangePct: pctChange(low.low, high.high),
    totalVolume: r(volume),
    avgVolume: r(volume / candles.length),
  };
}

const getKlines = tool({
  name: "get_klines",
  description:
    "Fetch OHLCV candles for a Binance spot pair. Returns summary stats (change, high/low and when, volume) and CSV rows, oldest first. Use end_time to look at history before a date.",
  schema: z.object({
    symbol: symbolSchema.describe("Binance spot pair, e.g. BTCUSDT"),
    interval: intervalSchema,
    limit: z.number().int().min(1).max(500).default(150).describe("Number of candles, at most 500"),
    end_time: z.number().int().positive().optional().describe("Unix seconds; only candles opening at or before it"),
  }),
  async run({ symbol, interval, limit, end_time }, { market }) {
    const candles = await market.klines(symbol, interval, { limit, endTime: end_time != null ? end_time * 1000 : undefined });
    if (candles.length === 0) {
      return { content: JSON.stringify({ symbol, interval, bars: 0, note: "No candles for this range" }), summary: `No ${symbol} candles` };
    }
    return {
      content: JSON.stringify({ symbol, interval, data: dataStamp(market, symbol), stats: candleStats(candles), csv: candlesCsv(candles) }),
      summary: `Read ${candles.length} ${symbol} ${interval} candles`,
    };
  },
});

const indicatorSchema = z.object({
  name: z.enum(["sma", "ema", "rsi", "macd", "bollinger", "atr", "vwap", "stoch_rsi"]),
  period: z.number().int().min(2).max(400).optional().describe("Length (SMA/EMA default 20, RSI/ATR 14, Bollinger 20)"),
  fast: z.number().int().min(2).max(200).optional().describe("MACD fast length, default 12"),
  slow: z.number().int().min(3).max(400).optional().describe("MACD slow length, default 26"),
  signal: z.number().int().min(2).max(200).optional().describe("MACD signal length, default 9"),
  mult: z.number().min(0.5).max(5).optional().describe("Bollinger standard deviations, default 2"),
});

type IndicatorRequest = z.output<typeof indicatorSchema>;

function computeIndicator(req: IndicatorRequest, candles: readonly Candle[]): { label: string; series: Record<string, Series> } {
  const closes = candles.map((c) => c.close);
  switch (req.name) {
    case "sma":
    case "ema": {
      const period = req.period ?? 20;
      return { label: `${req.name.toUpperCase()}(${period})`, series: { value: (req.name === "sma" ? sma : ema)(closes, period) } };
    }
    case "rsi": {
      const period = req.period ?? 14;
      return { label: `RSI(${period})`, series: { value: rsi(closes, period) } };
    }
    case "atr": {
      const period = req.period ?? 14;
      return { label: `ATR(${period})`, series: { value: atr(candles, period) } };
    }
    case "macd": {
      const [fast, slow, signal] = [req.fast ?? 12, req.slow ?? 26, req.signal ?? 9];
      const m = macd(closes, fast, slow, signal);
      return { label: `MACD(${fast},${slow},${signal})`, series: { macd: m.macd, signal: m.signal, histogram: m.histogram } };
    }
    case "bollinger": {
      const [period, mult] = [req.period ?? 20, req.mult ?? 2];
      const b = bollinger(closes, period, mult);
      return { label: `BB(${period},${mult})`, series: { upper: b.upper, middle: b.middle, lower: b.lower } };
    }
    case "vwap":
      return { label: "VWAP (UTC session)", series: { value: vwap(candles) } };
    case "stoch_rsi": {
      const period = req.period ?? 14;
      const s = stochRsi(closes, period, period);
      return { label: `StochRSI(${period})`, series: { k: s.k, d: s.d } };
    }
  }
}

const computeIndicators = tool({
  name: "compute_indicators",
  description:
    "Compute technical indicators on the latest candles with the chart's own formulas (Wilder RSI/ATR, SMA-seeded EMA, population-SD Bollinger, daily-UTC VWAP). Returns the last `last` values of each, aligned with bar times and closes.",
  schema: z.object({
    symbol: symbolSchema,
    interval: intervalSchema,
    indicators: z.array(indicatorSchema).min(1).max(8),
    last: z.number().int().min(1).max(50).default(5).describe("How many of the most recent values to return"),
  }),
  async run({ symbol, interval, indicators, last }, { market }) {
    const candles = await market.klines(symbol, interval, { limit: 1000 });
    if (candles.length === 0) return { content: JSON.stringify({ symbol, interval, note: "No candles" }), summary: `No ${symbol} data` };
    const tail = candles.slice(-last);
    const out = indicators.map((req) => {
      const { label, series } = computeIndicator(req, candles);
      const values = Object.fromEntries(Object.entries(series).map(([k, s]) => [k, s.slice(-last).map(r)]));
      return { indicator: label, values };
    });
    return {
      content: JSON.stringify({
        symbol,
        data: dataStamp(market, symbol),
        interval,
        computedOnBars: candles.length,
        times: tail.map((c) => iso(c.time)),
        closes: tail.map((c) => r(c.close)),
        indicators: out,
      }),
      summary: `Computed ${out.map((o) => o.indicator).join(", ")} on ${symbol} ${interval}`,
    };
  },
});

const getOrderbookSummary = tool({
  name: "get_orderbook_summary",
  description:
    "Snapshot of the Binance spot order book: best bid/ask, spread, resting liquidity within 0.5/1/2% of mid, bid/ask imbalance, and the largest walls. A snapshot only; it changes by the second.",
  schema: z.object({
    symbol: symbolSchema,
    levels: z.union([z.literal(20), z.literal(50), z.literal(100)]).default(100).describe("Book depth per side"),
  }),
  async run({ symbol, levels }, { market }) {
    const { bids, asks } = await market.depth(symbol, levels);
    if (bids.length === 0 || asks.length === 0) {
      return { content: JSON.stringify({ symbol, note: "Order book is empty" }), summary: `${symbol} book empty` };
    }
    const bestBid = bids[0][0];
    const bestAsk = asks[0][0];
    const mid = (bestBid + bestAsk) / 2;
    const within = (pct: number) => {
      const bidQty = bids.filter(([p]) => p >= mid * (1 - pct / 100)).reduce((s, [p, q]) => s + p * q, 0);
      const askQty = asks.filter(([p]) => p <= mid * (1 + pct / 100)).reduce((s, [p, q]) => s + p * q, 0);
      return {
        bidNotional: r(bidQty),
        askNotional: r(askQty),
        imbalance: bidQty + askQty > 0 ? r((bidQty - askQty) / (bidQty + askQty)) : null,
      };
    };
    const walls = (side: typeof bids) =>
      [...side]
        .sort((a, b) => b[0] * b[1] - a[0] * a[1])
        .slice(0, 3)
        .map(([p, q]) => ({ price: r(p), qty: r(q), notional: r(p * q), distancePct: pctChange(mid, p) }));
    return {
      content: JSON.stringify({
        symbol,
        data: dataStamp(market, symbol),
        levelsPerSide: Math.min(bids.length, asks.length),
        bestBid: r(bestBid),
        bestAsk: r(bestAsk),
        mid: r(mid),
        spread: r(bestAsk - bestBid),
        spreadBps: r(((bestAsk - bestBid) / mid) * 10_000),
        depth: { "0.5%": within(0.5), "1%": within(1), "2%": within(2) },
        notionalUnit: "quote asset",
        bidWalls: walls(bids),
        askWalls: walls(asks),
        note: "imbalance = (bid - ask) / (bid + ask); positive means more resting bids",
      }),
      summary: `Read the ${symbol} order book`,
    };
  },
});

const getFundingOi = tool({
  name: "get_funding_oi",
  description:
    "Binance USDT-margined perpetual data for the pair: mark and index price, last funding rate, funding interval, next funding time, and open interest. Binance markets only. Returns available=false when the pair has no Binance perpetual or the symbol is on another venue.",
  schema: z.object({ symbol: symbolSchema }),
  async run({ symbol }, { market }) {
    // Funding and OI are read from Binance only: never answer for another venue's market under its name.
    const ref = isUnservedSymbol(symbol) ? null : parseMarketRef(symbol);
    if (ref && ref.exchange !== "binance") {
      return {
        content: JSON.stringify({ symbol, available: false, reason: `Funding and open interest are only available for Binance markets here, not ${ref.exchange.toUpperCase()}` }),
        summary: `No funding data for ${symbol}`,
      };
    }
    const f = await market.fundingOi(symbol);
    if (!f) return { content: JSON.stringify({ symbol, available: false, reason: "No Binance USDT-margined perpetual for this pair" }), summary: `No ${symbol} perpetual` };
    const perDay = 24 / f.intervalHours;
    return {
      content: JSON.stringify({
        symbol,
        available: true,
        // The numbers are the Binance perpetual's, whatever market the chart shows.
        binanceSymbol: `BINANCE:${f.pair}.P`,
        data: dataStamp(market, `BINANCE:${f.pair}.P`),
        markPrice: r(f.markPrice),
        indexPrice: r(f.indexPrice),
        basisPct: pctChange(f.indexPrice, f.markPrice),
        fundingRatePct: r(f.fundingRate * 100),
        fundingIntervalHours: f.intervalHours,
        fundingRateAnnualizedPct: r(f.fundingRate * 100 * perDay * 365),
        nextFundingTime: new Date(f.nextFundingTime).toISOString(),
        openInterest: r(f.openInterest),
        openInterestNotional: r(f.openInterest * f.markPrice),
        note: `Funding settles every ${f.intervalHours}h on this perpetual; annualized assumes the current rate persists`,
      }),
      summary: `Read ${symbol} funding and open interest`,
    };
  },
});

const runBacktestTool = tool({
  name: "run_backtest",
  description:
    "Backtest a StrategySpec on recent candles with the Strategy Tester's engine (signal on close, fill at next open, 10,000 starting capital, fees and stop/take from the spec). Returns stats and the last trades.",
  schema: z.object({
    symbol: symbolSchema,
    interval: intervalSchema,
    bars: z.number().int().min(100).max(5000).default(1000).describe("Candles of history to test on"),
    spec: strategySpecSchema,
  }),
  async run({ symbol, interval, bars, spec }, { market }) {
    const candles = await market.klines(symbol, interval, { limit: bars });
    if (candles.length < 50) {
      return { content: JSON.stringify({ symbol, interval, note: `Only ${candles.length} candles; too few to test` }), summary: "Too little history" };
    }
    const { stats, trades } = runBacktest(candles, spec);
    const lastTrades = trades.slice(-5).map((t) => ({
      side: t.side,
      entry: `${iso(t.entryTime)} @ ${r(t.entryPrice)}`,
      exit: `${iso(t.exitTime)} @ ${r(t.exitPrice)} (${t.exitReason})`,
      pnlPct: r(t.pnlPct),
    }));
    return {
      content: JSON.stringify({
        symbol,
        interval,
        data: dataStamp(market, symbol),
        strategy: spec.name,
        tested: { bars: candles.length, from: iso(candles[0].time), to: iso(candles[candles.length - 1].time), capital: 10_000 },
        stats: {
          netProfitPct: r(stats.netProfitPct),
          buyHoldPct: r(stats.buyHoldPct),
          trades: stats.trades,
          winRatePct: r(stats.winRate),
          profitFactor: stats.profitFactor == null ? "no losing trades" : r(stats.profitFactor),
          maxDrawdownPct: r(stats.maxDrawdownPct),
          avgTradePct: r(stats.avgTradePct),
          fees: r(stats.fees),
        },
        lastTrades,
        caveat: "Past performance on this sample does not predict future results; no slippage modeled",
      }),
      summary: `Backtested "${spec.name}" on ${candles.length} ${symbol} ${interval} bars`,
    };
  },
});

const PROPOSAL_NOTE = "Shown to the user as a card to review. Nothing is active until they confirm it.";

const proposeAlert = tool({
  name: "propose_alert",
  description:
    "Propose a price alert for the user to confirm. Use this whenever the user asks to be alerted or notified. Check the current price with get_klines first so the direction is right.",
  schema: alertProposalSchema,
  async run(data) {
    return {
      content: JSON.stringify({ status: "proposed", note: PROPOSAL_NOTE }),
      summary: `Proposed an alert: ${data.symbol} ${data.direction} ${data.price}`,
      proposal: { kind: "alert", data },
    };
  },
});

const proposeStrategy = tool({
  name: "propose_strategy",
  description:
    "Propose a StrategySpec for the user to review, save, and run in the Strategy Tester. Use this whenever the user asks for a strategy. Prefer to run_backtest the spec first and report its results.",
  schema: z.object({ spec: strategySpecSchema }),
  async run({ spec }) {
    return {
      content: JSON.stringify({ status: "proposed", note: PROPOSAL_NOTE }),
      summary: `Proposed strategy "${spec.name}"`,
      proposal: { kind: "strategy", data: spec },
    };
  },
});

const proposeDrawings = tool({
  name: "propose_drawings",
  description:
    "Propose lines and zones to draw on the user's chart (support and resistance levels, trend lines, ranges). Use this when the user asks you to mark, draw or show levels. Every time and price must come from get_klines or the chart context. The user previews them on the chart and applies or discards them; nothing is drawn until they apply.",
  schema: drawingProposalSchema,
  async run(data) {
    return {
      content: JSON.stringify({ status: "proposed", count: data.drawings.length, note: PROPOSAL_NOTE }),
      summary: `Proposed ${data.drawings.length} drawing${data.drawings.length === 1 ? "" : "s"}: ${data.title}`,
      proposal: { kind: "drawings", data },
    };
  },
});

const TOOLS = [getKlines, computeIndicators, getOrderbookSummary, getFundingOi, runBacktestTool, proposeAlert, proposeStrategy, proposeDrawings];
const BY_NAME = new Map<string, ToolSpec<z.ZodType>>(TOOLS.map((t) => [t.name, t as unknown as ToolSpec<z.ZodType>]));

function inputSchema(schema: z.ZodType): BetaTool.InputSchema {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return { ...json, type: "object" };
}

/**
 * Tool definitions sent to the API. Built once and never reordered so the prompt-cache prefix stays
 * byte-identical; the last one carries the cache breakpoint for tools + system.
 */
export const TOOL_DEFINITIONS: BetaTool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: inputSchema(t.schema),
  eager_input_streaming: true,
}));

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");

/**
 * Validates and runs one tool call. Validation matters: with eager input streaming the API does not
 * check inputs, so a malformed or truncated call is returned to the model as an error to retry.
 */
export async function executeTool(name: string, input: unknown, deps: ToolDeps): Promise<ToolOutcome> {
  const spec = BY_NAME.get(name);
  if (!spec) return { content: `Unknown tool "${name}"`, summary: `Unknown tool ${name}`, isError: true };
  const parsed = spec.schema.safeParse(input);
  if (!parsed.success) {
    return { content: `Invalid input: ${issues(parsed.error)}`, summary: `Rejected ${name} input`, isError: true };
  }
  try {
    return await spec.run(parsed.data, deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { content: `Data source error: ${message}`, summary: `${name} failed`, isError: true };
  }
}
