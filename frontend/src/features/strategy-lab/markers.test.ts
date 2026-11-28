import { describe, expect, it } from "vitest";
import { buildLabMarkers, markerRun } from "./markers";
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
