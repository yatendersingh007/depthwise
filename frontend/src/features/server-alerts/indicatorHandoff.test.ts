import { describe, expect, it, vi } from "vitest";
import { requestIndicatorAlert, type AlertIndicatorDetail } from "@/features/indicators/alertHandoff";
import type { IndicatorInstance } from "@/lib/indicatorModel";
import type { Candle } from "@/lib/types";
import { EDITOR_OVERLAY_ID } from "./editorData";
import { ALERT_INDICATOR_EVENT, receiveIndicatorAlert, type HandoffCell } from "./indicatorHandoff";

const inst = (type: string, params: Record<string, unknown> = {}) => ({ id: `i-${type}`, type, params }) as unknown as IndicatorInstance;

const detail = (instance: IndicatorInstance, symbol = "BTCUSDT"): AlertIndicatorDetail => ({
  instance,
  label: "RSI 14",
  symbol,
  interval: "1h",
  outputs: [{ key: "rsi", label: "RSI" }],
  values: { rsi: 55 },
});

const cellFor = (symbol = "BTCUSDT") => ({
  symbol,
  interval: "1h" as const,
  candles: () => [{ time: 1, open: 1, high: 2, low: 0.5, close: 64000, volume: 1 } as Candle],
  openOverlay: vi.fn<(id: string, data?: any) => void>(),
  notify: vi.fn<NonNullable<HandoffCell["notify"]>>(),
});

/** A window-like target with the receiver listening, as IndicatorAlertReceiver does. */
function wire(...cells: HandoffCell[]) {
  const target = new EventTarget();
  for (const cell of cells) target.addEventListener(ALERT_INDICATOR_EVENT, (e) => receiveIndicatorAlert(e, cell));
  return target;
}

describe("indicator alert hand-off receiver", () => {
  it("opens the alert editor with a rule on the instance and takes the event", () => {
    const cell = cellFor();
    expect(requestIndicatorAlert(detail(inst("rsi", { period: 14 })), wire(cell))).toBe(true);
    expect(cell.openOverlay).toHaveBeenCalledTimes(1);
    const [id, data] = cell.openOverlay.mock.calls[0];
    expect(id).toBe(EDITOR_OVERLAY_ID);
    expect(data.price).toBe(64000);
    expect(data.draft.symbol).toBe("BTCUSDT");
    expect(data.draft.conditions[0]).toMatchObject({ kind: "rsi", period: 14 });
  });

  it("only the first matching cell takes it", () => {
    const a = cellFor();
    const b = cellFor();
    expect(requestIndicatorAlert(detail(inst("rsi")), wire(a, b))).toBe(true);
    expect(a.openOverlay).toHaveBeenCalledTimes(1);
    expect(b.openOverlay).not.toHaveBeenCalled();
  });

  it("ignores a hand-off from another symbol, so the legend falls back", () => {
    const cell = cellFor("ETHUSDT");
    expect(requestIndicatorAlert(detail(inst("rsi")), wire(cell))).toBe(false);
    expect(cell.openOverlay).not.toHaveBeenCalled();
  });

  it("takes an indicator rules can't watch and shows the alerts notice instead of the fallback", () => {
    const cell = cellFor();
    expect(requestIndicatorAlert(detail(inst("stoch")), wire(cell))).toBe(true);
    expect(cell.openOverlay).not.toHaveBeenCalled();
    expect(cell.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
  });
});
