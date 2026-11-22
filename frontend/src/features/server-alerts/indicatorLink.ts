import type { Notify } from "@/hooks/useToasts";
import type { IndicatorInstance } from "@/lib/indicatorModel";
import type { Interval } from "@/lib/types";
import { fireModeFields, newAlertInput } from "./describe";
import { EDITOR_OVERLAY_ID, editorTitle, type EditorData } from "./editorData";
import type { Condition } from "./types";

/**
 * The link between chart indicators and alert rules:
 * - `openAlertForIndicator(instance, target)` opens the alert editor with a rule on that indicator
 *   (the indicator legend's "Alert on <indicator>" item; see useIndicatorAlert for the hook form),
 * - `paramMismatch(condition, indicators)` says when an alert's rule uses other settings than the
 *   same indicator on the chart (alert cards show it, since alerts keep their own copy of the params).
 *
 * Server alerts compute indicators on the close (see backend/src/alerts/indicators.ts), so a chart
 * indicator on another source (HL/2, open…) counts as different.
 */

/** Indicator types an alert rule can watch. */
export const ALERTABLE_TYPES = ["rsi", "sma", "ema", "macd", "bb"] as const;

const num = (inst: IndicatorInstance, key: string, fallback: number) => {
  const v = Number(inst.params[key]);
  return Number.isFinite(v) ? v : fallback;
};
const clampInt = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));
const sourceOf = (inst: IndicatorInstance) => String(inst.params.source ?? "close");

/**
 * Why rules can't compute what this instance draws, or null when they can. Server rules compute on
 * the candle close, so an indicator applied to another indicator's output ("Apply to output of…")
 * or to another price source would become a different rule (an EMA of RSI turned into an EMA of
 * the close).
 */
export function unwatchableReason(inst: IndicatorInstance): string | null {
  if (inst.input) return "Alert rules compute on the close price, so they can't watch an indicator applied to another indicator's output.";
  if (sourceOf(inst) !== "close") return `Alert rules compute on the close price; this indicator uses ${sourceOf(inst)} prices.`;
  return null;
}

/** The rule an alert on this indicator starts with (its own parameters), or null when rules can't watch it. */
export function conditionForIndicator(inst: IndicatorInstance): Condition | null {
  if (unwatchableReason(inst)) return null;
  switch (inst.type) {
    case "rsi":
      return { kind: "rsi", period: clampInt(num(inst, "period", 14), 1, 200), op: "crosses_above", value: 70 };
    case "sma":
    case "ema":
      return { kind: "price_ma", ma: inst.type, period: clampInt(num(inst, "period", 20), 1, 400), op: "crosses_above" };
    case "macd": {
      const fast = clampInt(num(inst, "fast", 12), 1, 200);
      const slow = Math.max(fast + 1, clampInt(num(inst, "slow", 26), 2, 300));
      return { kind: "macd_cross", fast, slow, signal: clampInt(num(inst, "signal", 9), 1, 100), op: "crosses_above" };
    }
    case "bb":
      return { kind: "bb_touch", period: clampInt(num(inst, "period", 20), 1, 200), mult: Math.min(10, Math.max(0.1, num(inst, "mult", 2))), band: "either" };
    default:
      return null;
  }
}

export const canAlertOnIndicator = (inst: IndicatorInstance) => conditionForIndicator(inst) !== null;

/** Short name of the indicator with its settings, e.g. "RSI 14", "EMA 50", "MACD 12/26/9", "Bollinger 20, 2". */
export function indicatorAlertName(inst: IndicatorInstance): string | null {
  const c = conditionForIndicator(inst);
  if (!c) return null;
  switch (c.kind) {
    case "rsi":
      return `RSI ${c.period}`;
    case "price_ma":
      return `${c.ma.toUpperCase()} ${c.period}`;
    case "macd_cross":
      return `MACD ${c.fast}/${c.slow}/${c.signal}`;
    case "bb_touch":
      return `Bollinger ${c.period}, ${c.mult}`;
    default:
      return null;
  }
}

/** The menu item's text: "Alert on RSI 14". */
export const indicatorAlertLabel = (inst: IndicatorInstance) => `Alert on ${indicatorAlertName(inst) ?? "this indicator"}`;

/** Where the editor opens: the chart's symbol, interval and last price, and how to open an overlay. */
export interface IndicatorAlertTarget {
  symbol: string;
  interval: Interval;
  price: number | null;
  openOverlay: (id: string, data?: unknown) => void;
  notify?: Notify;
}

/**
 * Opens the alert editor prefilled with a rule on `inst` (its parameters, checked on candle close).
 * Returns false (with a notice) for an indicator alerts can't watch yet.
 */
export function openAlertForIndicator(inst: IndicatorInstance, target: IndicatorAlertTarget): boolean {
  const c = conditionForIndicator(inst);
  if (!c) {
    target.notify?.({
      kind: "error",
      title: "Alerts can't watch this indicator yet",
      body: unwatchableReason(inst) ?? "Alert rules cover price, % moves, RSI, moving averages, MACD and Bollinger bands.",
    });
    return false;
  }
  const draft = newAlertInput(target.symbol, target.interval, target.price, c.kind);
  draft.conditions = [c];
  Object.assign(draft, fireModeFields("once", draft));
  target.openOverlay(EDITOR_OVERLAY_ID, { draft, price: target.price, overlayTitle: editorTitle(draft, false) } satisfies EditorData);
  return true;
}

// ---- Settings that differ from the chart ----

const fmt = (n: number) => String(+n.toFixed(4));

/** Chart indicator types a rule corresponds to. */
function typesFor(c: Condition): readonly string[] {
  switch (c.kind) {
    case "rsi":
      return ["rsi"];
    case "price_ma":
    case "ma_cross":
      return [c.ma];
    case "macd_cross":
      return ["macd"];
    case "bb_touch":
      return ["bb"];
    default:
      return [];
  }
}

/** The settings of a chart indicator in the rule's terms, e.g. "14" for RSI, "12/26/9" for MACD. */
function settingsOf(inst: IndicatorInstance, c: Condition): string {
  switch (c.kind) {
    case "macd_cross":
      return `${num(inst, "fast", 12)}/${num(inst, "slow", 26)}/${num(inst, "signal", 9)}`;
    case "bb_touch":
      return `${num(inst, "period", 20)}, ${fmt(num(inst, "mult", 2))}`;
    default:
      return String(num(inst, "period", 0));
  }
}

function ruleSettings(c: Condition): string {
  switch (c.kind) {
    case "macd_cross":
      return `${c.fast}/${c.slow}/${c.signal}`;
    case "bb_touch":
      return `${c.period}, ${fmt(c.mult)}`;
    case "ma_cross":
      return `${c.fast} and ${c.slow}`;
    case "rsi":
    case "price_ma":
      return String(c.period);
    default:
      return "";
  }
}

const NAME: Partial<Record<string, string>> = { rsi: "RSI", sma: "SMA", ema: "EMA", macd: "MACD", bb: "Bollinger" };

/** Whether a chart instance computes exactly what the rule computes. */
function sameAs(inst: IndicatorInstance, c: Condition): boolean {
  // Applied to another indicator's output, it computes something else whatever its period.
  if (inst.input || sourceOf(inst) !== "close") return false;
  switch (c.kind) {
    case "rsi":
    case "price_ma":
      return num(inst, "period", NaN) === c.period;
    case "macd_cross":
      return num(inst, "fast", NaN) === c.fast && num(inst, "slow", NaN) === c.slow && num(inst, "signal", NaN) === c.signal;
    case "bb_touch":
      return num(inst, "period", NaN) === c.period && Math.abs(num(inst, "mult", NaN) - c.mult) < 1e-9;
    default:
      return false;
  }
}

/**
 * A short warning when the chart shows the rule's indicator only with other settings, e.g.
 * "Chart RSI is 21; this rule uses 14". Null when the chart has no such indicator (nothing to
 * compare) or one of them matches. Hidden instances count too: they are still the user's setup.
 */
export function paramMismatch(c: Condition, indicators: readonly IndicatorInstance[]): string | null {
  const types = typesFor(c);
  if (types.length === 0) return null;
  const same = indicators.filter((i) => types.includes(i.type));
  if (same.length === 0) return null;
  const name = NAME[same[0].type] ?? same[0].type.toUpperCase();

  const onPrice = (i: IndicatorInstance) => !i.input && sourceOf(i) === "close";
  if (c.kind === "ma_cross") {
    // Both averages must be on the chart, on the close.
    const periods = same.filter(onPrice).map((i) => num(i, "period", NaN));
    if (periods.includes(c.fast) && periods.includes(c.slow)) return null;
    const shown = [...new Set(same.map((i) => num(i, "period", NaN)))].sort((a, b) => a - b).join(", ");
    return `Chart ${name} ${same.length === 1 ? "is" : "lines are"} ${shown}; this rule compares ${ruleSettings(c)}`;
  }

  if (same.some((i) => sameAs(i, c))) return null;
  const onClose = same.filter(onPrice);
  if (onClose.length === 0) {
    if (same[0].input) return `Chart ${name} is applied to another indicator's output; alert rules use the close`;
    return `Chart ${name} uses ${sourceOf(same[0])} prices; alert rules use the close`;
  }
  const shown = [...new Set(onClose.map((i) => settingsOf(i, c)))].join(" and ");
  return `Chart ${name} is ${shown}; this rule uses ${ruleSettings(c)}`;
}
