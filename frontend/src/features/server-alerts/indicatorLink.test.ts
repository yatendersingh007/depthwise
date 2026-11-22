import { describe, expect, it, vi } from "vitest";
import type { IndicatorInstance } from "@/lib/indicatorModel";
import { EDITOR_OVERLAY_ID, type EditorData } from "./editorData";
import { canAlertOnIndicator, conditionForIndicator, indicatorAlertLabel, openAlertForIndicator, paramMismatch } from "./indicatorLink";

const inst = (type: string, params: Record<string, number | string> = {}, id = type): IndicatorInstance => ({
  id,
  type,
  params,
  color: "#fff",
  lineWidth: 2,
  visible: true,
});

describe("alert on an indicator", () => {
  it("starts from the instance's own settings", () => {
    expect(conditionForIndicator(inst("rsi", { period: 21, source: "close" }))).toEqual({ kind: "rsi", period: 21, op: "crosses_above", value: 70 });
    expect(conditionForIndicator(inst("ema", { period: 50 }))).toEqual({ kind: "price_ma", ma: "ema", period: 50, op: "crosses_above" });
    expect(conditionForIndicator(inst("macd", { fast: 8, slow: 21, signal: 5 }))).toEqual({ kind: "macd_cross", fast: 8, slow: 21, signal: 5, op: "crosses_above" });
    expect(conditionForIndicator(inst("bb", { period: 20, mult: 2.5 }))).toEqual({ kind: "bb_touch", period: 20, mult: 2.5, band: "either" });
  });

  it("keeps settings inside what the server accepts", () => {
    expect(conditionForIndicator(inst("sma", { period: 900 }))).toMatchObject({ period: 400 });
    expect(conditionForIndicator(inst("macd", { fast: 30, slow: 20, signal: 9 }))).toMatchObject({ fast: 30, slow: 31 });
  });

  it("says which indicators it can watch", () => {
    expect(canAlertOnIndicator(inst("rsi"))).toBe(true);
    expect(canAlertOnIndicator(inst("stoch"))).toBe(false);
    expect(indicatorAlertLabel(inst("rsi", { period: 14 }))).toBe("Alert on RSI 14");
    expect(indicatorAlertLabel(inst("macd", { fast: 12, slow: 26, signal: 9 }))).toBe("Alert on MACD 12/26/9");
  });

  it("opens the editor with that rule, checked at candle close", () => {
    const openOverlay = vi.fn();
    expect(openAlertForIndicator(inst("rsi", { period: 14 }), { symbol: "BTCUSDT", interval: "1h", price: 65000, openOverlay })).toBe(true);
    const [id, data] = openOverlay.mock.calls[0] as [string, EditorData];
    expect(id).toBe(EDITOR_OVERLAY_ID);
    expect(data.draft).toMatchObject({ symbol: "BTCUSDT", interval: "1h", conditions: [{ kind: "rsi", period: 14 }], triggerMode: "once", evaluateOn: "close" });
    expect(data.overlayTitle).toBe("New alert · BTCUSDT · 1H");
  });

  it("won't turn an indicator applied to another's output (or another source) into a rule on the close", () => {
    const emaOfRsi: IndicatorInstance = { ...inst("ema", { period: 20 }), input: { from: "rsi", output: "value" } };
    expect(conditionForIndicator(emaOfRsi)).toBeNull();
    expect(canAlertOnIndicator(emaOfRsi)).toBe(false);
    expect(conditionForIndicator(inst("rsi", { period: 14, source: "hl2" }))).toBeNull();
    expect(conditionForIndicator({ ...inst("rsi", { period: 14 }), input: { from: "obv", output: "value" } })).toBeNull();
    const notify = vi.fn();
    const openOverlay = vi.fn();
    expect(openAlertForIndicator(emaOfRsi, { symbol: "BTCUSDT", interval: "1h", price: 1, openOverlay, notify })).toBe(false);
    expect(openOverlay).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringMatching(/another indicator's output/) }));
  });

  it("explains instead of opening for an indicator it can't watch", () => {
    const openOverlay = vi.fn();
    const notify = vi.fn();
    expect(openAlertForIndicator(inst("stoch"), { symbol: "BTCUSDT", interval: "1h", price: null, openOverlay, notify })).toBe(false);
    expect(openOverlay).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
  });
});

describe("settings that differ from the chart", () => {
  const rsi14 = { kind: "rsi" as const, period: 14, op: "above" as const, value: 70 };

  it("is quiet when the chart has no such indicator or one matches", () => {
    expect(paramMismatch(rsi14, [])).toBeNull();
    expect(paramMismatch(rsi14, [inst("ema", { period: 14 })])).toBeNull();
    expect(paramMismatch(rsi14, [inst("rsi", { period: 21 }, "a"), inst("rsi", { period: 14, source: "close" }, "b")])).toBeNull();
    expect(paramMismatch({ kind: "price", op: "above", value: 1 }, [inst("rsi", { period: 3 })])).toBeNull();
  });

  it("names the chart's settings and the rule's", () => {
    expect(paramMismatch(rsi14, [inst("rsi", { period: 21 })])).toBe("Chart RSI is 21; this rule uses 14");
    expect(paramMismatch({ kind: "macd_cross", fast: 12, slow: 26, signal: 9, op: "crosses_above" }, [inst("macd", { fast: 12, slow: 26, signal: 7 })])).toBe(
      "Chart MACD is 12/26/7; this rule uses 12/26/9",
    );
    expect(paramMismatch({ kind: "bb_touch", period: 20, mult: 2, band: "either" }, [inst("bb", { period: 20, mult: 2.5 })])).toBe(
      "Chart Bollinger is 20, 2.5; this rule uses 20, 2",
    );
  });

  it("counts a different price source as different", () => {
    expect(paramMismatch(rsi14, [inst("rsi", { period: 14, source: "hl2" })])).toBe("Chart RSI uses hl2 prices; alert rules use the close");
  });

  it("counts an indicator applied to another's output as different, whatever its period", () => {
    const ema20 = { kind: "price_ma" as const, ma: "ema" as const, period: 20, op: "crosses_above" as const };
    const emaOfRsi: IndicatorInstance = { ...inst("ema", { period: 20 }), input: { from: "rsi", output: "value" } };
    expect(paramMismatch(ema20, [emaOfRsi])).toBe("Chart EMA is applied to another indicator's output; alert rules use the close");
    expect(paramMismatch(ema20, [emaOfRsi, inst("ema", { period: 20 }, "plain")])).toBeNull();
    expect(paramMismatch(ema20, [emaOfRsi, inst("ema", { period: 50 }, "plain")])).toBe("Chart EMA is 50; this rule uses 20");
  });

  it("needs both averages of a cross on the chart", () => {
    const cross = { kind: "ma_cross" as const, ma: "ema" as const, fast: 9, slow: 21, op: "crosses_above" as const };
    expect(paramMismatch(cross, [inst("ema", { period: 9 }, "a"), inst("ema", { period: 21 }, "b")])).toBeNull();
    expect(paramMismatch(cross, [inst("ema", { period: 9 }, "a"), inst("ema", { period: 50 }, "b")])).toBe("Chart EMA lines are 9, 50; this rule compares 9 and 21");
    expect(paramMismatch({ kind: "price_ma", ma: "sma", period: 50, op: "above" }, [inst("sma", { period: 200 })])).toBe("Chart SMA is 200; this rule uses 50");
  });
});
