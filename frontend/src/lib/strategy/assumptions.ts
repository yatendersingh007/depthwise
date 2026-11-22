import { DEFAULT_MAINTENANCE_PCT, liquidationDistancePct, type FillModel } from "./engine";
import type { Sizing, StrategySpec, TakeProfit } from "./spec";

/**
 * The Assumptions card: every setting that shapes a result, in plain language.
 * The same list is shown on each report and written at the top of the CSV, so
 * a result can always be read next to what it assumed.
 */

export interface Assumption {
  key:
    | "symbols"
    | "capital"
    | "sizing"
    | "leverage"
    | "pyramiding"
    | "risk"
    | "commission"
    | "funding"
    | "slippage"
    | "fill"
    | "intrabar"
    | "open"
    | "requested"
    | "tested"
    | "bars";
  label: string;
  value: string;
  /** True when the value deserves attention (e.g. history shorter than requested). */
  warn?: boolean;
}

export interface AssumptionInput {
  symbols: readonly string[];
  /** Timeframe label, e.g. "1h". */
  interval: string;
  capital: number;
  commissionPct: number;
  slippageBps: number;
  slippageTicks: number;
  fill: FillModel;
  /** The rule spec's sizing and risk; null for scripts, which size each order themselves. */
  spec: Pick<StrategySpec, "sizing" | "risk"> | null;
  /** Bars asked for per symbol; 0 = all available history. */
  requestedBars: number;
  /** Upper bound used for "all available history". */
  maxBars: number;
  /** Bars actually loaded (largest symbol). */
  bars: number;
  /** First and last loaded bar, unix seconds. */
  first: number;
  last: number;
  /** The loaded history reaches the symbol's first bar. */
  complete: boolean;
  /** Each walk-forward fold is flattened at its end. */
  flattenFolds?: boolean;
  /** Take-profit (maker) commission; same as `commissionPct` when absent. */
  makerFeePct?: number;
  /** Exposure cap as a multiple of equity (default 1). */
  leverage?: number;
  maintenancePct?: number;
  /** Extra same-side entries allowed (default 0). */
  pyramiding?: number;
  /** Perpetual funding; null or absent for spot. `source` says where the rates came from. */
  funding?: { ratePct: number; source: "estimate" | "history" | "unavailable" } | null;
  /** Finer candles used inside each bar (e.g. "5m"), or null. */
  intrabarInterval?: string | null;
  /** Intrabar precision was asked for (so a missing interval deserves a note). */
  intrabarRequested?: boolean;
  /** Plain description of the requested range; replaces the bar-count wording. */
  rangeText?: string;
}

const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const utc = (sec: number) => `${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** True when fewer bars exist than the user asked for (a fixed bar count that history could not fill). */
export function historyShortfall(requestedBars: number, bars: number, complete: boolean): boolean {
  return requestedBars > 0 && complete && bars < requestedBars;
}

export function describeSizing(s: Sizing): string {
  if (s.type === "fixed") return `${money(s.value)} (quote currency) per trade`;
  if (s.type === "riskPercent") return `Risk ${money(s.value)}% of equity per trade, between entry and stop`;
  return `${money(s.value)}% of equity per trade`;
}

export function describeRisk(risk: StrategySpec["risk"]): string {
  const level = (l: TakeProfit) => (l.type === "percent" ? `${l.value}%` : l.type === "atr" ? `${l.mult} × ATR(${l.period})` : `${l.value} × the stop distance`);
  const parts = [
    risk.stopLoss ? `stop ${level(risk.stopLoss)}` : null,
    risk.takeProfit ? `target ${level(risk.takeProfit)}` : null,
    risk.trailingStop ? `trailing stop ${level(risk.trailingStop)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "No stop, target or trailing stop";
}

export function buildAssumptions(i: AssumptionInput): Assumption[] {
  const short = historyShortfall(i.requestedBars, i.bars, i.complete);
  const requested = i.requestedBars > 0 ? `Last ${i.requestedBars.toLocaleString("en-US")} bars per symbol` : `All available history (up to ${i.maxBars.toLocaleString("en-US")} bars)`;
  const out: Assumption[] = [
    { key: "symbols", label: "Market", value: `${i.symbols.join(", ")} · ${i.interval}` },
    { key: "capital", label: "Starting capital", value: `${money(i.capital)} (quote currency), one shared account` },
    {
      key: "sizing",
      label: "Position size",
      value: i.spec ? describeSizing(i.spec.sizing) : "Set by the script on each order (default 100% of equity)",
    },
    leverageAssumption(i),
    {
      key: "pyramiding",
      label: "Adding to positions",
      value:
        (i.pyramiding ?? 0) > 0
          ? `Up to ${i.pyramiding} extra ${i.pyramiding === 1 ? "entry" : "entries"} in the same direction. Each entry is its own trade; adds keep the first entry's stop and target and close with it`
          : "Off: one entry per position, repeat entry signals are ignored",
    },
    ...(i.spec ? [{ key: "risk" as const, label: "Exits", value: describeRisk(i.spec.risk) }] : []),
    {
      key: "commission",
      label: "Commission",
      value:
        i.makerFeePct != null && i.makerFeePct !== i.commissionPct
          ? `Taker ${i.commissionPct}% on market orders and stops, maker ${i.makerFeePct}% on take-profit limit fills (percent of traded value)`
          : `${i.commissionPct}% of traded value on each side`,
    },
    ...(i.funding ? [fundingAssumption(i.funding)] : []),
    { key: "slippage", label: "Slippage", value: `${i.slippageBps} bps + ${i.slippageTicks} tick${i.slippageTicks === 1 ? "" : "s"} against you on market fills; take-profit fills at its price` },
    {
      key: "fill",
      label: "Fills",
      value: `Rules are checked when a bar closes; orders fill at ${i.fill === "close" ? "that bar's close" : "the next bar's open"}. No later bar is ever used`,
    },
    {
      key: "intrabar",
      label: "Intrabar rule",
      value: i.intrabarInterval
        ? `Checked on ${i.intrabarInterval} candles inside each bar: stops, targets and trailing stops follow those candles in time order. Inside one ${i.intrabarInterval} candle that reaches both, we count the stop`
        : `Only open, high, low and close are known inside a bar: if one bar reaches both stop and target, we count the stop. A bar that opens past a level fills at its open. Trailing stops move at each close and can trigger from the next bar${
            i.intrabarRequested ? ". Finer candles were not available for this timeframe and range" : ""
          }`,
      ...(i.intrabarRequested && !i.intrabarInterval ? { warn: true } : {}),
    },
    {
      key: "open",
      label: "Open at the end",
      value: i.flattenFolds
        ? "Each walk-forward fold is closed at its last bar; a position open after the final bar is shown as unrealized"
        : "A position still open after the last bar is valued at that close (unrealized) and left out of closed-trade stats",
    },
    { key: "requested", label: "Requested range", value: i.rangeText ?? requested },
    { key: "tested", label: "Tested range", value: `${utc(i.first)} to ${utc(i.last)}` },
    {
      key: "bars",
      label: "Bars used",
      value: short
        ? `${i.bars.toLocaleString("en-US")} of ${i.requestedBars.toLocaleString("en-US")} requested: the market's history is shorter than requested`
        : `${i.bars.toLocaleString("en-US")}${i.complete ? " (the market's full history)" : ""}`,
      warn: short,
    },
  ];
  return out;
}

function leverageAssumption(i: AssumptionInput): Assumption {
  const lev = i.leverage ?? 1;
  if (!(lev > 1)) return { key: "leverage", label: "Leverage", value: "1x: orders shrink so total exposure never exceeds equity; no liquidation" };
  const mm = i.maintenancePct ?? DEFAULT_MAINTENANCE_PCT;
  const dist = liquidationDistancePct(lev, mm)!;
  return {
    key: "leverage",
    label: "Leverage",
    value: `${lev}x: exposure up to ${lev} × equity. A position is liquidated when account equity falls to the ${mm}% maintenance margin, about ${dist.toFixed(1)}% against a full-size position. Liquidations close at that price; venues may also charge a liquidation fee`,
    warn: true,
  };
}

function fundingAssumption(f: NonNullable<AssumptionInput["funding"]>): Assumption {
  const est = `${f.ratePct}% per 8 hours`;
  const value =
    f.source === "history"
      ? `Perpetual: settled funding rates from the exchange, charged at every settlement time the venue used (every 8, 4 or 1 hours). Outside the settled history, an estimated ${f.ratePct}% per funding time on the same schedule. Longs pay a positive rate, shorts receive it`
      : `Perpetual: an estimated ${est} at 00:00, 08:00 and 16:00 UTC. Longs pay a positive rate, shorts receive it${
          f.source === "unavailable" ? ". Settled rates could not be loaded, so the estimate was used" : ""
        }`;
  return f.source === "unavailable" ? { key: "funding", label: "Funding", value, warn: true } : { key: "funding", label: "Funding", value };
}

/** Short label for a card's warning badge, from its flagged rows. */
export function assumptionsWarning(items: readonly Assumption[]): string | null {
  const flagged = items.filter((a) => a.warn);
  if (flagged.length === 0) return null;
  if (flagged.length > 1) return `${flagged.length} things to check`;
  const k = flagged[0].key;
  return k === "bars" ? "Less history than requested" : k === "leverage" ? "Leveraged" : k === "funding" ? "Funding estimated" : k === "intrabar" ? "No finer candles" : `Check ${flagged[0].label.toLowerCase()}`;
}
