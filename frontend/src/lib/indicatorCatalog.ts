import { CALENDARS, nextSession, sessionStart, type CalendarId } from "./calendar";
import * as ta from "./indicators";
import { COLORS } from "./indicatorPalette";
import type { Candle } from "./types";

/**
 * The indicator library: what each indicator is called, its parameters and
 * how it turns candles into drawable outputs. Instances (lib/indicatorModel)
 * refer to entries here by `type`.
 */

export type Category = "averages" | "bands" | "trend" | "levels" | "oscillators" | "volume" | "volatility";

export const CATEGORIES: readonly { id: Category; label: string }[] = [
  { id: "averages", label: "Moving averages" },
  { id: "bands", label: "Bands & channels" },
  { id: "trend", label: "Trend" },
  { id: "levels", label: "VWAP & levels" },
  { id: "oscillators", label: "Oscillators" },
  { id: "volume", label: "Volume" },
  { id: "volatility", label: "Volatility" },
];

export type ParamValue = number | string;
export type Params = Record<string, ParamValue>;

interface ParamBase {
  key: string;
  label: string;
}
export interface NumberParam extends ParamBase {
  kind: "int" | "float";
  default: number;
  min: number;
  max: number;
  step?: number;
}
export interface ChoiceParam extends ParamBase {
  kind: "choice";
  default: string;
  options: readonly { value: string; label: string }[];
}
/** A bar time (unix seconds) picked on the chart; 0 = not set yet. */
export interface AnchorParam extends ParamBase {
  kind: "anchor";
  default: 0;
}
export type ParamDef = NumberParam | ChoiceParam | AnchorParam;

/** One drawable result of an indicator. */
export interface Output {
  key: string;
  label: string;
  values: ta.Series;
  kind?: "line" | "histogram";
  /** Fixed color; omitted = the instance's color. */
  color?: string;
  /** Per-point colors (histograms). */
  colors?: (string | undefined)[];
  /** Fixed width; omitted = the instance's line width. */
  width?: 1 | 2 | 3 | 4;
  style?: "solid" | "dashed" | "dotted";
  /** Draw points only (Parabolic SAR). */
  dots?: boolean;
  /** Show the last value on the price axis (default true). */
  axisLabel?: boolean;
}

export interface ComputeInput {
  candles: readonly Candle[];
  params: Params;
  /** Seconds per bar (for annualizing and choosing pivot periods). */
  barSeconds: number;
  /** Trading calendar of the chart's symbol, for indicators that reset per session (default 24/7). */
  calendarId?: CalendarId;
}

/** The session-of-bar function a session indicator resets on; undefined (UTC days) for 24/7 markets. */
function sessionOf(calendarId: CalendarId | undefined): ((timeSec: number) => number) | undefined {
  if (!calendarId || calendarId === "24x7") return undefined;
  const cal = CALENDARS[calendarId];
  // Bars arrive in time order: reuse the current session until the next one opens.
  let open = Number.NaN;
  let until = Number.NaN;
  return (t) => {
    const ms = t * 1000;
    if (ms >= open && ms < until) return open;
    open = sessionStart(cal, ms);
    until = nextSession(cal, open)?.open ?? open;
    return open;
  };

}

export interface IndicatorDef {
  type: string;
  name: string;
  /** Short legend/axis name, e.g. "BB". */
  short: string;
  category: Category;
  description: string;
  /** "overlay" draws on the price pane by default; "pane" gets its own pane. */
  placement: "overlay" | "pane";
  params: readonly ParamDef[];
  color: string;
  /** Dashed reference levels (e.g. RSI 70/30). */
  levels?: readonly number[];
  precision?: number;
  /** Earlier points change when a bar is added (regression channel), so redraw everything per tick. */
  repaint?: boolean;
  /** Drawn by a chart layer instead of series. */
  custom?: "volumeProfile";
  /** Extra search terms. */
  keywords?: string;
  compute(input: ComputeInput): Output[];
}

// --- Parameter helpers -------------------------------------------------------------
const int = (key: string, label: string, def: number, min = 1, max = 500): NumberParam => ({ key, label, kind: "int", default: def, min, max });
const float = (key: string, label: string, def: number, min: number, max: number, step = 0.1): NumberParam => ({
  key,
  label,
  kind: "float",
  default: def,
  min,
  max,
  step,
});
const length = (def: number, min = 1) => int("period", "Length", def, min);
const SOURCE_LABELS: Record<ta.Source, string> = {
  close: "Close",
  open: "Open",
  high: "High",
  low: "Low",
  hl2: "HL/2",
  hlc3: "HLC/3",
  ohlc4: "OHLC/4",
};
const sourceParam: ChoiceParam = {
  key: "source",
  label: "Source",
  kind: "choice",
  default: "close",
  options: ta.SOURCES.map((value) => ({ value, label: SOURCE_LABELS[value] })),
};

const n = (p: Params, key: string) => Number(p[key]);
const s = (p: Params, key: string) => String(p[key]);
const src = ({ candles, params }: ComputeInput) => ta.source(candles, s(params, "source") as ta.Source);
const closes = (candles: readonly Candle[]) => candles.map((c) => c.close);

/** Histogram colors by sign. */
const bySign = (values: ta.Series) => values.map((v) => (v == null ? undefined : v >= 0 ? COLORS.histUp : COLORS.histDown));
/** Histogram colors by whether the bar rose from the previous one. */
const byRise = (values: ta.Series) =>
  values.map((v, i) => (v == null ? undefined : i > 0 && values[i - 1] != null && v < (values[i - 1] as number) ? COLORS.histDown : COLORS.histUp));

const band = (b: ta.BandsResult, name: string): Output[] => [
  { key: "middle", label: name, values: b.middle },
  { key: "upper", label: "Upper", values: b.upper, width: 1, axisLabel: false },
  { key: "lower", label: "Lower", values: b.lower, width: 1, axisLabel: false },
];

/** A simple moving-average entry: one line on a source. */
const average = (type: string, name: string, short: string, color: string, fn: (v: number[], period: number) => ta.Series, description: string, def = 20): IndicatorDef => ({
  type,
  name,
  short,
  category: "averages",
  description,
  placement: "overlay",
  params: [length(def), sourceParam],
  color,
  compute: (input) => [{ key: "ma", label: short, values: fn(src(input), n(input.params, "period")) }],
});

// --- The catalog ---------------------------------------------------------------------
export const INDICATORS: readonly IndicatorDef[] = [
  // Moving averages
  average("sma", "Simple Moving Average", "SMA", COLORS.sma, ta.sma, "Arithmetic mean of the last N values."),
  average("ema", "Exponential Moving Average", "EMA", COLORS.ema, ta.ema, "Weights recent values more, reacting faster than an SMA.", 50),
  average("wma", "Weighted Moving Average", "WMA", COLORS.lime, ta.wma, "Linearly weighted mean; the newest value counts most."),
  average("hma", "Hull Moving Average", "HMA", COLORS.magenta, ta.hma, "Low-lag average built from weighted MAs.", 21),
  average("dema", "Double EMA", "DEMA", COLORS.teal, ta.dema, "2·EMA − EMA(EMA): less lag than an EMA."),
  average("tema", "Triple EMA", "TEMA", COLORS.coral, ta.tema, "Triple-smoothed EMA with lag removed."),
  {
    type: "vwma",
    name: "Volume Weighted Moving Average",
    short: "VWMA",
    category: "averages",
    description: "Moving average weighted by each bar's volume.",
    placement: "overlay",
    params: [length(20), sourceParam],
    color: COLORS.amber,
    compute: (input) => [
      {
        key: "ma",
        label: "VWMA",
        values: ta.vwma(
          src(input),
          input.candles.map((c) => c.volume),
          n(input.params, "period"),
        ),
      },
    ],
  },

  // Bands & channels
  {
    type: "bb",
    name: "Bollinger Bands",
    short: "BB",
    category: "bands",
    description: "SMA with bands N standard deviations above and below.",
    placement: "overlay",
    params: [length(20, 2), float("mult", "StdDev", 2, 0.1, 10), sourceParam],
    color: COLORS.bb,
    keywords: "bollinger",
    compute: (input) => band(ta.bollinger(src(input), n(input.params, "period"), n(input.params, "mult")), "Basis"),
  },
  {
    type: "keltner",
    name: "Keltner Channels",
    short: "KC",
    category: "bands",
    description: "EMA with bands a multiple of ATR away.",
    placement: "overlay",
    params: [length(20), float("mult", "Multiplier", 2, 0.1, 10), int("atrPeriod", "ATR length", 10), sourceParam],
    color: COLORS.blue,
    compute: (input) =>
      band(ta.keltner(input.candles, src(input), n(input.params, "period"), n(input.params, "mult"), n(input.params, "atrPeriod")), "Basis"),
  },
  {
    type: "donchian",
    name: "Donchian Channels",
    short: "DC",
    category: "bands",
    description: "Highest high and lowest low of the last N bars.",
    placement: "overlay",
    params: [length(20)],
    color: COLORS.amber,
    compute: ({ candles, params }) => band(ta.donchian(candles, n(params, "period")), "Basis"),
  },
  {
    type: "envelope",
    name: "Envelopes",
    short: "ENV",
    category: "bands",
    description: "SMA with bands a fixed percentage above and below.",
    placement: "overlay",
    params: [length(20), float("percent", "Percent", 10, 0.1, 50), sourceParam],
    color: COLORS.violet,
    compute: (input) => band(ta.envelope(src(input), n(input.params, "period"), n(input.params, "percent")), "Basis"),
  },

  // Trend
  {
    type: "ichimoku",
    name: "Ichimoku Cloud",
    short: "Ichimoku",
    category: "trend",
    description: "Conversion and base lines, leading spans and the lagging span.",
    placement: "overlay",
    params: [int("conversion", "Conversion", 9), int("base", "Base", 26), int("spanB", "Span B", 52), int("displacement", "Displacement", 26)],
    color: COLORS.blue,
    keywords: "kinko hyo cloud",
    compute: ({ candles, params }) => {
      const r = ta.ichimoku(candles, n(params, "conversion"), n(params, "base"), n(params, "spanB"), n(params, "displacement"));
      return [
        { key: "conversion", label: "Conversion", values: r.conversion, width: 1 },
        { key: "base", label: "Base", values: r.base, color: COLORS.ichimokuBase, width: 1 },
        { key: "spanA", label: "Span A", values: r.spanA, color: COLORS.ichimokuSpanA, width: 1, axisLabel: false },
        { key: "spanB", label: "Span B", values: r.spanB, color: COLORS.ichimokuSpanB, width: 1, axisLabel: false },
        { key: "lagging", label: "Lagging", values: r.lagging, color: COLORS.ichimokuLagging, width: 1, axisLabel: false },
      ];
    },
  },
  {
    type: "supertrend",
    name: "Supertrend",
    short: "ST",
    category: "trend",
    description: "ATR trailing stop that flips with the trend.",
    placement: "overlay",
    params: [int("atrPeriod", "ATR length", 10), float("factor", "Factor", 3, 0.1, 20)],
    color: COLORS.up,
    compute: ({ candles, params }) => {
      const r = ta.supertrend(candles, n(params, "atrPeriod"), n(params, "factor"));
      return [
        { key: "up", label: "Up", values: r.value.map((v, i) => (r.direction[i] === 1 ? v : null)) },
        { key: "down", label: "Down", values: r.value.map((v, i) => (r.direction[i] === -1 ? v : null)), color: COLORS.down },
      ];
    },
  },
  {
    type: "psar",
    name: "Parabolic SAR",
    short: "SAR",
    category: "trend",
    description: "Stop-and-reverse points that trail price and accelerate with the trend.",
    placement: "overlay",
    params: [float("start", "Start", 0.02, 0.001, 1, 0.01), float("increment", "Increment", 0.02, 0.001, 1, 0.01), float("max", "Maximum", 0.2, 0.01, 1, 0.01)],
    color: COLORS.light,
    keywords: "parabolic stop reverse",
    compute: ({ candles, params }) => [
      { key: "sar", label: "SAR", values: ta.parabolicSar(candles, n(params, "start"), n(params, "increment"), n(params, "max")), dots: true },
    ],
  },
  {
    type: "linreg",
    name: "Linear Regression Channel",
    short: "LinReg",
    category: "trend",
    description: "Least-squares line over the last N bars with deviation bands.",
    placement: "overlay",
    params: [length(100, 2), float("mult", "Deviation", 2, 0.1, 10), sourceParam],
    color: COLORS.teal,
    repaint: true,
    keywords: "regression channel",
    compute: (input) => {
      const r = ta.linearRegressionChannel(src(input), n(input.params, "period"), n(input.params, "mult"));
      return [
        { key: "middle", label: "Middle", values: r.middle },
        { key: "upper", label: "Upper", values: r.upper, width: 1, style: "dashed", axisLabel: false },
        { key: "lower", label: "Lower", values: r.lower, width: 1, style: "dashed", axisLabel: false },
      ];
    },
  },
  {
    type: "adx",
    name: "Average Directional Index",
    short: "ADX",
    category: "trend",
    description: "Trend strength (ADX) with +DI and −DI.",
    placement: "pane",
    params: [int("diPeriod", "DI length", 14), int("adxPeriod", "ADX smoothing", 14)],
    color: COLORS.amber,
    levels: [20],
    precision: 2,
    keywords: "dmi directional movement",
    compute: ({ candles, params }) => {
      const r = ta.adx(candles, n(params, "diPeriod"), n(params, "adxPeriod"));
      return [
        { key: "adx", label: "ADX", values: r.adx },
        { key: "plus", label: "+DI", values: r.plusDI, color: COLORS.up, width: 1 },
        { key: "minus", label: "−DI", values: r.minusDI, color: COLORS.down, width: 1 },
      ];
    },
  },
  {
    type: "aroon",
    name: "Aroon",
    short: "Aroon",
    category: "trend",
    description: "How many bars since the N-bar high and low, in percent.",
    placement: "pane",
    params: [length(14)],
    color: COLORS.amber,
    levels: [70, 30],
    precision: 2,
    compute: ({ candles, params }) => {
      const r = ta.aroon(candles, n(params, "period"));
      return [
        { key: "up", label: "Up", values: r.up },
        { key: "down", label: "Down", values: r.down, color: COLORS.ema },
      ];
    },
  },

  // VWAP & levels
  {
    type: "vwap",
    name: "VWAP (session)",
    short: "VWAP",
    category: "levels",
    description: "Volume-weighted average price, resetting at each session open (00:00 UTC for crypto).",
    placement: "overlay",
    params: [],
    color: COLORS.vwap,
    compute: ({ candles, calendarId }) => [{ key: "vwap", label: "VWAP", values: ta.vwap(candles, sessionOf(calendarId)) }],

  },
  {
    type: "avwap",
    name: "Anchored VWAP",
    short: "AVWAP",
    category: "levels",
    description: "VWAP accumulated from a bar you click on the chart.",
    placement: "overlay",
    params: [{ key: "anchor", label: "Anchor", kind: "anchor", default: 0 }],
    color: COLORS.pink,
    keywords: "anchored vwap",
    compute: ({ candles, params }) => {
      const anchor = n(params, "anchor");
      return anchor > 0 ? [{ key: "avwap", label: "AVWAP", values: ta.anchoredVwap(candles, anchor) }] : [];
    },
  },
  {
    type: "pivots",
    name: "Pivot Points",
    short: "Pivots",
    category: "levels",
    description: "Support and resistance from the previous period's high, low and close.",
    placement: "overlay",
    params: [
      {
        key: "kind",
        label: "Type",
        kind: "choice",
        default: "classic",
        options: [
          { value: "classic", label: "Classic" },
          { value: "fibonacci", label: "Fibonacci" },
          { value: "camarilla", label: "Camarilla" },
        ],
      },
      {
        key: "period",
        label: "Period",
        kind: "choice",
        default: "auto",
        options: [
          { value: "auto", label: "Auto" },
          { value: "day", label: "Daily" },
          { value: "week", label: "Weekly" },
          { value: "month", label: "Monthly" },
          { value: "year", label: "Yearly" },
        ],
      },
    ],
    color: COLORS.gold,
    keywords: "support resistance camarilla fibonacci",
    compute: ({ candles, params, barSeconds }) => {
      const choice = s(params, "period") as ta.PivotPeriod;
      const period = choice === "auto" ? ta.autoPivotPeriod(barSeconds) : choice;
      const r = ta.pivotPoints(candles, s(params, "kind") as ta.PivotKind, period);
      const level = (key: keyof ta.PivotLevels, color: string): Output => ({ key, label: key.toUpperCase(), values: r[key], color, width: 1, axisLabel: false });
      return [
        { key: "p", label: "P", values: r.p, axisLabel: false },
        level("r1", COLORS.pivotR),
        level("r2", COLORS.pivotR),
        level("r3", COLORS.pivotR),
        level("s1", COLORS.pivotS),
        level("s2", COLORS.pivotS),
        level("s3", COLORS.pivotS),
      ];
    },
  },
  {
    type: "vp",
    name: "Volume Profile (visible range)",
    short: "VPVR",
    category: "levels",
    description: "Volume by price for the bars on screen, with POC and value area.",
    placement: "overlay",
    params: [int("rows", "Rows", 24, 6, 200), int("valueArea", "Value area %", 70, 10, 95), int("width", "Width %", 30, 10, 70)],
    color: COLORS.gold,
    custom: "volumeProfile",
    keywords: "vpvr poc value area volume by price",
    compute: () => [],
  },

  // Oscillators
  {
    type: "rsi",
    name: "Relative Strength Index",
    short: "RSI",
    category: "oscillators",
    description: "Wilder's momentum oscillator, 0–100.",
    placement: "pane",
    params: [length(14, 2), sourceParam],
    color: COLORS.rsi,
    levels: [70, 30],
    precision: 2,
    compute: (input) => [{ key: "rsi", label: "RSI", values: ta.rsi(src(input), n(input.params, "period")) }],
  },
  {
    type: "stoch",
    name: "Stochastic",
    short: "Stoch",
    category: "oscillators",
    description: "Close relative to the N-bar range (%K) and its average (%D).",
    placement: "pane",
    params: [int("period", "%K length", 14), int("kSmooth", "%K smoothing", 1), int("dSmooth", "%D smoothing", 3)],
    color: COLORS.stochK,
    levels: [80, 20],
    precision: 2,
    compute: ({ candles, params }) => {
      const r = ta.stoch(candles, n(params, "period"), n(params, "kSmooth"), n(params, "dSmooth"));
      return [
        { key: "k", label: "%K", values: r.k },
        { key: "d", label: "%D", values: r.d, color: COLORS.stochD, width: 1 },
      ];
    },
  },
  {
    type: "stochRsi",
    name: "Stochastic RSI",
    short: "StochRSI",
    category: "oscillators",
    description: "Stochastic applied to RSI values.",
    placement: "pane",
    params: [int("k", "K", 3), int("d", "D", 3), int("rsiPeriod", "RSI length", 14, 2), int("stochPeriod", "Stoch length", 14, 2), sourceParam],
    color: COLORS.stochK,
    levels: [80, 20],
    precision: 2,
    compute: (input) => {
      const p = input.params;
      const r = ta.stochRsi(src(input), n(p, "rsiPeriod"), n(p, "stochPeriod"), n(p, "k"), n(p, "d"));
      return [
        { key: "k", label: "%K", values: r.k, width: 1 },
        { key: "d", label: "%D", values: r.d, color: COLORS.stochD, width: 1 },
      ];
    },
  },
  {
    type: "macd",
    name: "MACD",
    short: "MACD",
    category: "oscillators",
    description: "Difference of two EMAs, its signal line and histogram.",
    placement: "pane",
    params: [int("fast", "Fast", 12), int("slow", "Slow", 26), int("signal", "Signal", 9), sourceParam],
    color: COLORS.macd,
    keywords: "moving average convergence divergence",
    compute: (input) => {
      const p = input.params;
      const r = ta.macd(src(input), n(p, "fast"), n(p, "slow"), n(p, "signal"));
      return [
        { key: "hist", label: "Histogram", values: r.histogram, kind: "histogram", colors: bySign(r.histogram), color: COLORS.histUp, axisLabel: false },
        { key: "macd", label: "MACD", values: r.macd, width: 1 },
        { key: "signal", label: "Signal", values: r.signal, color: COLORS.signal, width: 1 },
      ];
    },
  },
  {
    type: "cci",
    name: "Commodity Channel Index",
    short: "CCI",
    category: "oscillators",
    description: "Typical price's distance from its average in mean deviations.",
    placement: "pane",
    params: [length(20, 2)],
    color: COLORS.teal,
    levels: [100, -100],
    precision: 2,
    compute: ({ candles, params }) => [{ key: "cci", label: "CCI", values: ta.cci(candles, n(params, "period")) }],
  },
  {
    type: "willr",
    name: "Williams %R",
    short: "%R",
    category: "oscillators",
    description: "Close relative to the N-bar high, from 0 to −100.",
    placement: "pane",
    params: [length(14)],
    color: COLORS.violet,
    levels: [-20, -80],
    precision: 2,
    keywords: "williams percent range",
    compute: ({ candles, params }) => [{ key: "r", label: "%R", values: ta.williamsR(candles, n(params, "period")) }],
  },
  {
    type: "roc",
    name: "Rate of Change",
    short: "ROC",
    category: "oscillators",
    description: "Percent change over N bars.",
    placement: "pane",
    params: [length(9), sourceParam],
    color: COLORS.blue,
    levels: [0],
    precision: 2,
    compute: (input) => [{ key: "roc", label: "ROC", values: ta.roc(src(input), n(input.params, "period")) }],
  },
  {
    type: "mom",
    name: "Momentum",
    short: "MOM",
    category: "oscillators",
    description: "Price change over N bars.",
    placement: "pane",
    params: [length(10), sourceParam],
    color: COLORS.amber,
    levels: [0],
    compute: (input) => [{ key: "mom", label: "MOM", values: ta.momentum(src(input), n(input.params, "period")) }],
  },
  {
    type: "mfi",
    name: "Money Flow Index",
    short: "MFI",
    category: "oscillators",
    description: "Volume-weighted RSI on typical price.",
    placement: "pane",
    params: [length(14)],
    color: COLORS.magenta,
    levels: [80, 20],
    precision: 2,
    compute: ({ candles, params }) => [{ key: "mfi", label: "MFI", values: ta.mfi(candles, n(params, "period")) }],
  },
  {
    type: "trix",
    name: "TRIX",
    short: "TRIX",
    category: "oscillators",
    description: "Rate of change of a triple-smoothed EMA of log price (×10000).",
    placement: "pane",
    params: [length(18)],
    color: COLORS.coral,
    levels: [0],
    precision: 3,
    compute: ({ candles, params }) => [{ key: "trix", label: "TRIX", values: ta.trix(closes(candles), n(params, "period")) }],
  },
  {
    type: "uo",
    name: "Ultimate Oscillator",
    short: "UO",
    category: "oscillators",
    description: "Buying pressure averaged over three timeframes.",
    placement: "pane",
    params: [int("fast", "Fast", 7), int("middle", "Middle", 14), int("slow", "Slow", 28)],
    color: COLORS.teal,
    levels: [70, 30],
    precision: 2,
    compute: ({ candles, params }) => [
      { key: "uo", label: "UO", values: ta.ultimateOscillator(candles, n(params, "fast"), n(params, "middle"), n(params, "slow")) },
    ],
  },
  {
    type: "ao",
    name: "Awesome Oscillator",
    short: "AO",
    category: "oscillators",
    description: "SMA(5) − SMA(34) of the bar midpoint; green when rising.",
    placement: "pane",
    params: [int("fast", "Fast", 5), int("slow", "Slow", 34)],
    color: COLORS.up,
    compute: ({ candles, params }) => {
      const v = ta.awesomeOscillator(candles, n(params, "fast"), n(params, "slow"));
      return [{ key: "ao", label: "AO", values: v, kind: "histogram", colors: byRise(v), color: COLORS.histUp }];
    },
  },
  {
    type: "elder",
    name: "Elder Ray",
    short: "Elder",
    category: "oscillators",
    description: "Bull power (high − EMA) and bear power (low − EMA).",
    placement: "pane",
    params: [length(13)],
    color: COLORS.up,
    keywords: "bull bear power",
    compute: ({ candles, params }) => {
      const r = ta.elderRay(candles, n(params, "period"));
      return [
        { key: "bull", label: "Bull", values: r.bull, kind: "histogram", color: COLORS.histUp },
        { key: "bear", label: "Bear", values: r.bear, kind: "histogram", color: COLORS.histDown },
      ];
    },
  },
  {
    type: "bbpct",
    name: "Bollinger %B",
    short: "%B",
    category: "oscillators",
    description: "Where price sits between the Bollinger Bands (0 = lower, 1 = upper).",
    placement: "pane",
    params: [length(20, 2), float("mult", "StdDev", 2, 0.1, 10), sourceParam],
    color: COLORS.bb,
    levels: [1, 0],
    precision: 3,
    keywords: "percent b bollinger",
    compute: (input) => [{ key: "b", label: "%B", values: ta.percentB(src(input), n(input.params, "period"), n(input.params, "mult")) }],
  },

  // Volume
  {
    type: "volma",
    name: "Volume + MA",
    short: "Vol",
    category: "volume",
    description: "Volume bars in their own pane with a moving average.",
    placement: "pane",
    params: [length(20)],
    color: COLORS.gold,
    precision: 0,
    keywords: "volume moving average",
    compute: ({ candles, params }) => {
      const vol = candles.map((c) => c.volume);
      return [
        {
          key: "volume",
          label: "Volume",
          values: vol,
          kind: "histogram",
          colors: candles.map((c) => (c.close >= c.open ? COLORS.histUp : COLORS.histDown)),
          color: COLORS.histUp,
        },
        { key: "ma", label: "MA", values: ta.sma(vol, n(params, "period")) },
      ];
    },
  },
  {
    type: "obv",
    name: "On-Balance Volume",
    short: "OBV",
    category: "volume",
    description: "Running total of volume signed by the close-to-close move.",
    placement: "pane",
    params: [],
    color: COLORS.blue,
    precision: 0,
    compute: ({ candles }) => [{ key: "obv", label: "OBV", values: ta.obv(candles) }],
  },
  {
    type: "ad",
    name: "Accumulation/Distribution",
    short: "A/D",
    category: "volume",
    description: "Running total of volume weighted by where each bar closed in its range.",
    placement: "pane",
    params: [],
    color: COLORS.teal,
    precision: 0,
    keywords: "accumulation distribution",
    compute: ({ candles }) => [{ key: "ad", label: "A/D", values: ta.accumulationDistribution(candles) }],
  },
  {
    type: "cmf",
    name: "Chaikin Money Flow",
    short: "CMF",
    category: "volume",
    description: "Money-flow volume over total volume for the last N bars.",
    placement: "pane",
    params: [length(20)],
    color: COLORS.up,
    levels: [0],
    precision: 3,
    compute: ({ candles, params }) => [{ key: "cmf", label: "CMF", values: ta.chaikinMoneyFlow(candles, n(params, "period")) }],
  },
  {
    type: "cvd",
    name: "Cumulative Volume Delta (est.)",
    short: "CVD",
    category: "volume",
    description: "Buy−sell volume estimated from each candle's body vs range; no trade data.",
    placement: "pane",
    params: [
      {
        key: "reset",
        label: "Reset",
        kind: "choice",
        default: "none",
        options: [
          { value: "none", label: "Never" },
          { value: "day", label: "Daily (UTC)" },
        ],
      },
    ],
    color: COLORS.amber,
    precision: 0,
    keywords: "delta order flow",
    compute: ({ candles, params }) => [{ key: "cvd", label: "CVD", values: ta.cumulativeVolumeDelta(candles, s(params, "reset") === "day") }],
  },

  // Volatility
  {
    type: "atr",
    name: "Average True Range",
    short: "ATR",
    category: "volatility",
    description: "Wilder-smoothed average of the true range.",
    placement: "pane",
    params: [length(14)],
    color: COLORS.atr,
    compute: ({ candles, params }) => [{ key: "atr", label: "ATR", values: ta.atr(candles, n(params, "period")) }],
  },
  {
    type: "hv",
    name: "Historical Volatility",
    short: "HV",
    category: "volatility",
    description: "Annualized standard deviation of log returns, in percent (365-day year).",
    placement: "pane",
    params: [length(10, 2)],
    color: COLORS.magenta,
    precision: 2,
    compute: ({ candles, params, barSeconds }) => [
      { key: "hv", label: "HV", values: ta.historicalVolatility(closes(candles), n(params, "period"), (365 * 86400) / barSeconds) },
    ],
  },
  {
    type: "zscore",
    name: "Z-Score",
    short: "Z",
    category: "volatility",
    description: "Distance from the N-bar mean in standard deviations.",
    placement: "pane",
    params: [length(20, 2), sourceParam],
    color: COLORS.blue,
    levels: [2, 0, -2],
    precision: 2,
    keywords: "zscore standard score",
    compute: (input) => [{ key: "z", label: "Z", values: ta.zScore(src(input), n(input.params, "period")) }],
  },
  {
    type: "bbw",
    name: "Bollinger Band Width",
    short: "BBW",
    category: "volatility",
    description: "Width of the Bollinger Bands relative to the basis.",
    placement: "pane",
    params: [length(20, 2), float("mult", "StdDev", 2, 0.1, 10), sourceParam],
    color: COLORS.bb,
    precision: 4,
    keywords: "bandwidth squeeze",
    compute: (input) => [{ key: "bbw", label: "BBW", values: ta.bandWidth(src(input), n(input.params, "period"), n(input.params, "mult")) }],
  },
];

const BY_TYPE = new Map(INDICATORS.map((d) => [d.type, d]));

export const indicatorDef = (type: string): IndicatorDef | undefined => BY_TYPE.get(type);

/** Default parameter values of an indicator. */
export const defaultParams = (def: IndicatorDef): Params => Object.fromEntries(def.params.map((p) => [p.key, p.default]));

/**
 * Whether an indicator can run on another indicator's output ("Apply to output of…"): it reads one
 * price source and nothing else (Keltner also needs a real high/low range, so it is left out).
 */
export const acceptsInput = (def: IndicatorDef) => !def.custom && def.type !== "keltner" && def.params.some((p) => p.key === "source");

/** Default parameters in words for picker rows, e.g. "Length 14 · Close"; empty when there are none. */
export function paramSummary(def: IndicatorDef): string {
  return def.params
    .filter((p) => p.kind !== "anchor")
    .map((p) => (p.kind === "choice" ? (p.options.find((o) => o.value === p.default)?.label ?? p.default) : `${p.label} ${p.default}`))
    .join(" · ");
}

/** Coerces a stored value into a valid one for the parameter. */
export function sanitizeParam(param: ParamDef, value: unknown): ParamValue {
  if (param.kind === "choice") return param.options.some((o) => o.value === value) ? (value as string) : param.default;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return param.default;
  if (param.kind === "anchor") return num > 0 ? Math.floor(num) : 0;
  const clamped = Math.min(param.max, Math.max(param.min, num));
  return param.kind === "int" ? Math.round(clamped) : Math.round(clamped * 1e6) / 1e6;
}

const formatAnchor = (sec: number) => {
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

/** Legend/axis title, e.g. "BB 20 2" or "Pivots Fibonacci". Non-default choices are appended. */
export function indicatorTitle(def: IndicatorDef, params: Params): string {
  const parts = [def.short];
  for (const p of def.params) {
    const v = params[p.key];
    switch (p.kind) {
      case "anchor":
        parts.push(Number(v) > 0 ? formatAnchor(Number(v)) : "(not anchored)");
        break;
      case "choice":
        if (v !== p.default || p.key === "kind") parts.push(p.options.find((o) => o.value === v)?.label ?? String(v));
        break;
      default:
        parts.push(String(v));
    }
  }
  return parts.join(" ");
}

/** Result of checking a typed number against a parameter's limits. */
export type NumberCheck = { ok: true; value: number } | { ok: false; message: string };

/** Validates raw input for a number parameter: no silent clamping, a message saying what is allowed. */
export function checkNumberParam(param: NumberParam, raw: string): NumberCheck {
  const range = `${param.min} to ${param.max}`;
  const text = raw.trim();
  const n = Number(text);
  if (text === "" || !Number.isFinite(n)) return { ok: false, message: `Enter a number from ${range}.` };
  if (param.kind === "int" && !Number.isInteger(n)) return { ok: false, message: `Enter a whole number from ${range}.` };
  if (n < param.min || n > param.max) return { ok: false, message: `${param.label} must be from ${range}.` };
  return { ok: true, value: param.kind === "int" ? n : Math.round(n * 1e6) / 1e6 };
}

// --- Search ------------------------------------------------------------------------

export interface IndicatorMatch {
  def: IndicatorDef;
  score: number;
  /** [start, end) ranges of `def.name` to highlight. */
  highlight: [number, number][];
}

/** Word starts of a name, e.g. "Relative Strength Index" -> [0, 9, 18]. */
function wordStarts(name: string): number[] {
  const starts: number[] = [];
  for (let i = 0; i < name.length; i++) if (/[a-z0-9]/i.test(name[i]) && (i === 0 || !/[a-z0-9]/i.test(name[i - 1]))) starts.push(i);
  return starts;
}

/** Scores one query word against an indicator (0 = no match) and says which part of the name matched. */
function scoreWord(def: IndicatorDef, word: string): { score: number; highlight: [number, number][] } {
  const name = def.name.toLowerCase();
  const short = def.short.toLowerCase();
  const starts = wordStarts(def.name);
  const acronym = starts.map((i) => name[i]).join("");
  const keywords = (def.keywords ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const at = name.indexOf(word);
  const nameHit: [number, number][] = at >= 0 ? [[at, at + word.length]] : [];
  const acronymHit = (n: number): [number, number][] => starts.slice(0, n).map((i) => [i, i + 1]);

  if (short === word) return { score: 1000, highlight: nameHit.length ? nameHit : acronym.startsWith(word) ? acronymHit(word.length) : [] };
  if (acronym === word) return { score: 900, highlight: acronymHit(word.length) };
  if (def.type.toLowerCase() === word) return { score: 850, highlight: nameHit };
  if (short.startsWith(word)) return { score: 800, highlight: nameHit };
  if (name.startsWith(word)) return { score: 700, highlight: nameHit };
  const wordAt = starts.find((i) => name.startsWith(word, i));
  if (wordAt != null) return { score: 600, highlight: [[wordAt, wordAt + word.length]] };
  if (keywords.includes(word)) return { score: 550, highlight: [] };
  if (keywords.some((k) => k.startsWith(word))) return { score: 500, highlight: [] };
  if (acronym.startsWith(word) && word.length > 1) return { score: 450, highlight: acronymHit(word.length) };
  if (at >= 0) return { score: 400, highlight: nameHit };
  if (short.includes(word)) return { score: 350, highlight: [] };
  if (keywords.some((k) => k.includes(word))) return { score: 250, highlight: [] };
  if (def.description.toLowerCase().includes(word)) return { score: 100, highlight: [] };
  // Loose subsequence in the name ("bolb" -> Bollinger Bands): typo-tolerant, lowest rank.
  if (word.length >= 3) {
    const hits: [number, number][] = [];
    let from = 0;
    for (const ch of word) {
      const i = name.indexOf(ch, from);
      if (i < 0) return { score: 0, highlight: [] };
      hits.push([i, i + 1]);
      from = i + 1;
    }
    return { score: 20, highlight: hits };
  }
  return { score: 0, highlight: [] };
}

/** Merges overlapping or touching ranges. */
function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * Ranks indicators for a search query: exact short name and acronym first ("rsi", "bb", "macd",
 * "vwap"), then prefixes, whole words, keywords, substrings, descriptions and loose subsequences.
 * Every query word must match. Ties keep catalog order. An empty query returns everything.
 */
export function matchIndicators(query: string, defs: readonly IndicatorDef[] = INDICATORS): IndicatorMatch[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return defs.map((def) => ({ def, score: 0, highlight: [] }));
  const out: (IndicatorMatch & { order: number })[] = [];
  defs.forEach((def, order) => {
    let score = 0;
    const highlight: [number, number][] = [];
    for (const w of words) {
      const r = scoreWord(def, w);
      if (r.score === 0) return;
      score += r.score;
      highlight.push(...r.highlight);
    }
    out.push({ def, score, highlight: mergeRanges(highlight), order });
  });
  return out.sort((a, b) => b.score - a.score || a.order - b.order).map(({ def, score, highlight }) => ({ def, score, highlight }));
}
