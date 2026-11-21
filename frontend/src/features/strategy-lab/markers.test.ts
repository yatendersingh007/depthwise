import { describe, expect, it } from "vitest";
import { buildLabMarkers } from "./markers";

const C = { up: "#0a0", down: "#a00" };
const candles = [100, 200, 300, 400].map((time) => ({ time }));
const trade = (entryTime: number, exitTime: number) => ({ symbol: "BTCUSDT", side: "long" as const, entryTime, exitTime, pnl: 1, pnlPct: 1 });

describe("buildLabMarkers", () => {
  it("drops trades that start or end after the last shown candle (Rewind must not leak the future)", () => {
    const result = {
      trades: [trade(100, 200), trade(300, 500), trade(600, 700)],
      open: [{ symbol: "BTCUSDT", side: "short" as const, entryTime: 800 }],
    };
    const times = buildLabMarkers(result, "BTCUSDT", candles, null, C).map((m) => m.time);
    // First trade in full, only the entry of the second, nothing of the third or the open position.
    expect(times).toEqual([100, 200, 300]);
  });

  it("keeps everything inside the candles, drops earlier bars and other symbols", () => {
    const result = { trades: [trade(50, 150), trade(200, 400), { ...trade(200, 300), symbol: "ETHUSDT" }] };
    const markers = buildLabMarkers(result, "BTCUSDT", candles, "BTCUSDT:long:200", C);
    expect(markers.map((m) => m.time)).toEqual([150, 200, 400]);
    expect(markers.filter((m) => m.size === 2)).toHaveLength(2);
  });

  it("returns nothing without candles", () => {
    expect(buildLabMarkers({ trades: [trade(1, 2)] }, "BTCUSDT", [], null, C)).toEqual([]);
  });
});
