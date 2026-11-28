import { describe, expect, it } from "vitest";
import type { IPrimitivePaneRenderer, SeriesAttachedParameter, Time } from "lightweight-charts";
import { OrderLineLayer } from "@/lib/drawings";
import type { ChartPalette } from "@/lib/theme";
import { TradeGlyphLayer, buildLabMarkers, markerRun } from "./markers";
import { getLabState, setLabViewing, setTask, updatePrefs } from "./store";

const candles = [100, 200, 300, 400].map((time) => ({ time }));
const trade = (entryTime: number, exitTime: number, pnl = 1) => ({ symbol: "BTCUSDT", side: "long" as const, entryTime, exitTime, pnl, pnlPct: pnl, qty: 0.5 });

describe("buildLabMarkers", () => {
  it("drops trades that start or end after the last shown candle (Rewind must not leak the future)", () => {
    const result = {
      trades: [trade(100, 200), trade(300, 500), trade(600, 700)],
      open: [{ symbol: "BTCUSDT", side: "short" as const, entryTime: 800 }],
    };
    const times = buildLabMarkers(result, "BTCUSDT", candles, null).map((m) => m.time);
    // First trade in full, only the entry of the second, nothing of the third or the open position.
    expect(times).toEqual([100, 200, 300]);
  });

  it("keeps everything inside the candles, drops earlier bars and other symbols", () => {
    const result = { trades: [trade(50, 150), trade(200, 400), { ...trade(200, 300), symbol: "ETHUSDT" }] };
    const markers = buildLabMarkers(result, "BTCUSDT", candles, "BTCUSDT:long:200");
    expect(markers.map((m) => m.time)).toEqual([150, 200, 400]);
    expect(markers.filter((m) => m.selected)).toHaveLength(2);
  });

  it("draws entries as chevrons with a size badge and exits with their P&L, colored by direction", () => {
    const result = { trades: [trade(100, 200, -2)], open: [{ symbol: "BTCUSDT", side: "short" as const, entryTime: 300, qty: 1.25 }] };
    const [entry, exit, open] = buildLabMarkers(result, "BTCUSDT", candles, null);
    expect(entry).toMatchObject({ kind: "entry", position: "below", tone: "up", label: "0.5" });
    expect(exit).toMatchObject({ kind: "exit", position: "above", tone: "down" });
    expect(exit.label).toMatch(/2\.00%/);
    expect(open).toMatchObject({ kind: "entry", side: "short", position: "above", tone: "down", label: "1.25 · open" });
    expect(entry.id).toBe("lab-trade:BTCUSDT:long:100");
  });

  it("returns nothing without candles", () => {
    expect(buildLabMarkers({ trades: [trade(1, 2)] }, "BTCUSDT", [], null)).toEqual([]);
  });
});

describe("marker lifecycle (leaving the Strategy Lab tab clears the chart's markers)", () => {
  const done = { status: "done", value: { result: { trades: [] } }, context: { interval: "1h" } } as unknown as Parameters<typeof setTask<"backtest">>[1];

  it("draws a finished run only while a Lab view is on screen, and again when it returns", () => {
    updatePrefs({ showMarkers: true });
    setTask("backtest", done);
    expect(getLabState().viewers).toBe(0);
    expect(markerRun(getLabState(), true, "1h")).toBeNull(); // result exists, tab not open: no markers

    setLabViewing(1); // the Lab tab opens
    expect(markerRun(getLabState(), true, "1h")).not.toBeNull();

    setLabViewing(-1); // the user leaves the tab
    expect(markerRun(getLabState(), true, "1h")).toBeNull();

    setLabViewing(1); // and comes back: restored without a new run
    expect(markerRun(getLabState(), true, "1h")).toBe(getLabState().backtest);
    setLabViewing(-1);
  });

  it("stays on while either the dock tab or the expanded view is open", () => {
    setLabViewing(1);
    setLabViewing(1);
    setLabViewing(-1);
    expect(markerRun(getLabState(), true, "1h")).not.toBeNull();
    setLabViewing(-1);
    expect(markerRun(getLabState(), true, "1h")).toBeNull();
    expect(getLabState().viewers).toBe(0);
    setLabViewing(-1); // never negative
    expect(getLabState().viewers).toBe(0);
  });

  it("still honours the Markers switch, the timeframe and the focused cell", () => {
    setLabViewing(1);
    expect(markerRun(getLabState(), false, "1h")).toBeNull();
    expect(markerRun(getLabState(), true, "4h")).toBeNull();
    updatePrefs({ showMarkers: false });
    expect(markerRun(getLabState(), true, "1h")).toBeNull();
    updatePrefs({ showMarkers: true });
    setTask("backtest", { status: "idle" });
    expect(markerRun(getLabState(), true, "1h")).toBeNull(); // no scorecard or markers before Run
    setLabViewing(-1);
  });
});

describe("Strategy Lab glyphs and Paper order lines share the price pane", () => {
  const rank = { bottom: 0, normal: 1, top: 2 } as const;
  const zOf = (layer: { paneViews(): readonly { zOrder?(): "bottom" | "normal" | "top" }[] }) => layer.paneViews()[0].zOrder?.() ?? "normal";

  // A canvas that records nothing and a chart that maps time to x = time and price to y = price.
  const ctx = new Proxy({ measureText: () => ({ width: 20 }) } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => {}),
    set: () => true,
  }) as unknown as CanvasRenderingContext2D;
  const target = { useMediaCoordinateSpace: (cb: (s: unknown) => void) => cb({ context: ctx, mediaSize: { width: 500, height: 300 } }) } as unknown as Parameters<IPrimitivePaneRenderer["draw"]>[0];
  const param = {
    chart: { timeScale: () => ({ timeToCoordinate: (t: number) => t, options: () => ({ barSpacing: 8 }) }) },
    series: { priceToCoordinate: (p: number) => p },
    requestUpdate: () => {},
  } as unknown as SeriesAttachedParameter<Time>;

  it("paints the glyphs below the order lines, so a position label is never overprinted", () => {
    // Both "top" put the later-attached layer (the glyphs, mounted by the chart plugin host) over the label box.
    expect(rank[zOf(new TradeGlyphLayer({} as ChartPalette))]).toBeLessThan(rank[zOf(new OrderLineLayer())]);
  });

  it("still answers hit tests on top, so a click on a glyph selects its trade", () => {
    const palette = { up: "#0f0", down: "#f00", card: "#000", cardBorder: "#333", monoFamily: "monospace" } as ChartPalette;
    const layer = new TradeGlyphLayer(palette);
    layer.attached(param);
    const glyphs = buildLabMarkers({ trades: [trade(100, 200)] }, "BTCUSDT", candles, null);
    layer.set(glyphs, candles.map((c) => ({ ...c, high: 120, low: 100 })), palette);
    layer.paneViews()[0].renderer()?.draw(target);
    // The entry chevron sits below the low (y 100) at x 100; the exit diamond above the high at x 200.
    const hit = layer.hitTest(100, 100 + 10 + 5);
    expect(hit).toMatchObject({ zOrder: "top", externalId: expect.stringContaining("lab-trade:") });
  });
});
