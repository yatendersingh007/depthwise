import type { Candle } from "@/lib/types";

/** Prompts sent by the chart hint and the suggestions. */
export const EXPLAIN_PROMPT = "Explain this move.";
export const DESCRIBE_PROMPT = "Describe the setup in the selected range and what it means for the current picture.";

/** What a suggestion does: send a question now, put a started question in the box, or arm the range tool. */
export type SuggestionAction = { kind: "send"; prompt: string; withVisible?: boolean } | { kind: "prefill"; text: string } | { kind: "arm" };

export interface Suggestion {
  id: string;
  title: string;
  /** One line under the title. */
  hint: string;
  action: SuggestionAction;
}

export interface SuggestionInput {
  symbol: string;
  /** Timeframe label, e.g. "1H". */
  tf: string;
  /** The selected chart range on this symbol and timeframe, if any. */
  range: { bars: number } | null;
  /** Legend labels of the indicators drawn on the chart. */
  indicators: readonly string[];
  /** The open paper position on this symbol, if any. */
  position: { qty: number; avgPrice: number } | null;
}

export const MAX_SUGGESTIONS = 4;

const baseOf = (symbol: string) => symbol.replace(/(USDT|USDC|FDUSD|BUSD|BTC|ETH)$/, "") || symbol;

/**
 * Up to four suggestions built from what is on screen, most specific first: the selected range,
 * an open paper position, the first indicator, then a description of the visible bars, an alert
 * and the derivatives picture as fillers.
 */
export function suggestionsFor(p: SuggestionInput): Suggestion[] {
  const out: Suggestion[] = [];
  const where = `${p.symbol} ${p.tf}`;
  if (p.range) {
    out.push({ id: "explain", title: "Explain this move", hint: `The ${p.range.bars} selected bars`, action: { kind: "send", prompt: EXPLAIN_PROMPT } });
  }
  if (p.position && p.position.qty !== 0) {
    const side = p.position.qty > 0 ? "long" : "short";
    out.push({
      id: "position",
      title: `Review my ${side}`,
      hint: `Paper ${side} on ${p.symbol}: is the idea still intact?`,
      action: {
        kind: "send",
        prompt: `Review my open paper ${side} on ${p.symbol} (${Math.abs(p.position.qty)} at an average of ${p.position.avgPrice}). Is the setup still intact on ${p.tf}, and at what price would the idea be wrong?`,
        withVisible: true,
      },
    });
  }
  const indicator = p.indicators[0];
  if (indicator) {
    out.push({
      id: "indicator",
      title: `What is ${indicator} saying?`,
      hint: p.indicators.length > 1 ? `And how it agrees with the other ${p.indicators.length - 1}` : "Read it against price",
      action: {
        kind: "send",
        prompt: `What is ${indicator} saying on ${where} right now, and does price action agree${p.indicators.length > 1 ? ` with it and with ${p.indicators.slice(1, 4).join(", ")}` : ""}?`,
        withVisible: true,
      },
    });
  }
  out.push({
    id: "describe",
    title: p.range ? "Describe the selection" : "Describe this setup",
    hint: p.range ? "Trend, momentum and levels in the range" : "Uses the bars on screen and your indicators",
    action: p.range
      ? { kind: "send", prompt: DESCRIBE_PROMPT, withVisible: true }
      : { kind: "send", prompt: `Describe the current setup on ${where}: trend, momentum, volatility and key levels.`, withVisible: true },
  });
  if (!p.range) out.push({ id: "select", title: "Explain a move", hint: "Pick bars on the chart first", action: { kind: "arm" } });
  out.push({ id: "alert", title: "Set up an alert", hint: `“Alert me when ${baseOf(p.symbol)} …”`, action: { kind: "prefill", text: `Alert me when ${baseOf(p.symbol)} ` } });
  out.push({
    id: "flow",
    title: "Funding and order book",
    hint: "Perp funding, open interest and depth",
    action: { kind: "send", prompt: `What do funding, open interest and the order book say about ${p.symbol} right now?` },
  });
  return out.slice(0, MAX_SUGGESTIONS);
}

/**
 * The latest move for the empty-state card: the change over the last 24 hours when the bars are
 * shorter than a day and enough are loaded, else the change of the last bar. Null without data.
 */
export function recentChange(candles: readonly Candle[]): { pct: number; label: string } | null {
  if (candles.length < 2) return null;
  const last = candles[candles.length - 1];
  const bar = last.time - candles[candles.length - 2].time;
  if (bar > 0 && bar < 86_400) {
    const target = last.time - 86_400;
    let i = candles.length - 1;
    while (i > 0 && candles[i].time > target) i--;
    if (candles[i].time <= target && candles[i].close > 0) return { pct: ((last.close - candles[i].close) / candles[i].close) * 100, label: "24h" };
  }
  const prev = candles[candles.length - 2].close;
  return prev > 0 ? { pct: ((last.close - prev) / prev) * 100, label: "last bar" } : null;
}
