import { describe, expect, it } from "vitest";
import type { ReplaySession } from "@/features/layouts-replay/replay/store";
import type { Drawing } from "./model";
import { drawingsBefore, replayCutoff } from "./replayCut";

const bar = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 0 });
const session = (patch: Partial<ReplaySession> = {}) =>
  ({ phase: "active", cell: 0, symbol: "BTCUSDT", interval: "1h", bars: [bar(100), bar(200), bar(300)], cursor: 1, startIndex: 1, ...patch }) as ReplaySession;

const d = (id: string, ...times: number[]): Drawing => ({ id, type: "trend", points: times.map((time) => ({ time, price: 1 })) }) as Drawing;

describe("replay drawing cut", () => {
  it("uses the cursor bar time on the rewound cell only", () => {
    expect(replayCutoff(session(), 0, "BTCUSDT")).toBe(200);
    expect(replayCutoff(session(), 1, "BTCUSDT")).toBeNull();
    expect(replayCutoff(session(), 0, "ETHUSDT")).toBeNull();
    expect(replayCutoff(null, 0, "BTCUSDT")).toBeNull();
    expect(replayCutoff(session({ phase: "loading" }), 0, "BTCUSDT")).toBe(-Infinity);
  });

  it("hides drawings with any anchor after the cursor", () => {
    const ds = [d("past", 100, 200), d("fib", 250, 300), d("straddle", 150, 300)];
    expect(drawingsBefore(ds, 200).map((x) => x.id)).toEqual(["past"]);
    expect(drawingsBefore(ds, null)).toBe(ds);
    expect(drawingsBefore(ds, -Infinity)).toEqual([]);
  });
});
