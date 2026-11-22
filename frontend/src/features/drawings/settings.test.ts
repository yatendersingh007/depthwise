import { describe, expect, it, vi } from "vitest";
import { ALL_INTERVALS, normalizeDrawing, normalizeIntervals, shownOnInterval, type Drawing } from "./model";
import { dragSpot, nudgeSpot } from "./quickBarSpot";
import {
  SETTINGS_OVERLAY_ID,
  anchorFields,
  changed,
  editsAnchors,
  fromUtcInput,
  intervalPreset,
  intervalsSummary,
  openDrawingSettings,
  parsePrice,
  toUtcInput,
  withAnchor,
} from "./settings";
import { commitDrawings } from "./store";

describe("anchor fields", () => {
  it("names each point and offers only the coordinates that matter", () => {
    expect(anchorFields("hline", 1)).toEqual([{ label: "Price", time: false, price: true }]);
    expect(anchorFields("vline", 1)).toEqual([{ label: "Time", time: true, price: false }]);
    expect(anchorFields("pitchfork", 3).map((f) => f.label)).toEqual(["Pivot", "Reaction 1", "Reaction 2"]);
    expect(anchorFields("path", 4).map((f) => f.label)).toEqual(["Point 1", "Point 2", "Point 3", "Point 4"]);
    const planner = anchorFields("long", 3);
    expect(planner.map((f) => f.label)).toEqual(["Entry", "Target (and end time)", "Stop"]);
    expect(planner[2]).toMatchObject({ time: false, price: true });
  });

  it("leaves freehand strokes to be moved as a whole", () => {
    expect(editsAnchors("brush")).toBe(false);
    expect(editsAnchors("highlighter")).toBe(false);
    expect(editsAnchors("trend")).toBe(true);
  });

  it("edits one point; the planner's stop follows the target's end time", () => {
    const pts = [
      { time: 100, price: 10 },
      { time: 200, price: 12 },
      { time: 200, price: 9 },
    ];
    expect(withAnchor(pts, "trend", 0, { price: 11 })[0]).toEqual({ time: 100, price: 11 });
    const moved = withAnchor(pts, "long", 1, { time: 300 });
    expect(moved[1].time).toBe(300);
    expect(moved[2].time).toBe(300);
    expect(pts[1].time).toBe(200); // the input is not changed
    expect(withAnchor(pts, "long", 5, { price: 1 })).toEqual(pts);
  });
});

describe("UTC time inputs", () => {
  it("round-trips unix seconds through a datetime-local value read as UTC", () => {
    const t = Date.UTC(2026, 10, 22, 14, 5) / 1000;
    expect(toUtcInput(t)).toBe("2026-11-22T14:05");
    expect(fromUtcInput("2026-11-22T14:05")).toBe(t);
    expect(fromUtcInput("2026-11-22T14:05:30")).toBe(t + 30);
  });

  it("rejects partial or impossible dates", () => {
    expect(fromUtcInput("")).toBeNull();
    expect(fromUtcInput("2026-11-22")).toBeNull();
    expect(fromUtcInput("2026-02-31T10:00")).toBeNull();
    expect(fromUtcInput("2026-11-22T25:00")).toBeNull();
    expect(toUtcInput(Number.NaN)).toBe("");
  });

  it("reads prices with thousands separators and rejects junk", () => {
    expect(parsePrice("64,250.5")).toBe(64250.5);
    expect(parsePrice(" 0.00012 ")).toBe(0.00012);
    expect(parsePrice("abc")).toBeNull();
    expect(parsePrice("")).toBeNull();
  });
});

describe("timeframe visibility", () => {
  it("stores a sorted subset, dropping unknown values; every timeframe means unset", () => {
    expect(normalizeIntervals(["4h", "1m", "bogus", "4h"])).toEqual(["1m", "4h"]);
    expect(normalizeIntervals([...ALL_INTERVALS])).toBeNull();
    expect(normalizeIntervals([])).toEqual([]);
    expect(normalizeIntervals("1h")).toBeNull();
  });

  it("shows a drawing only on its timeframes", () => {
    const d = { intervals: ["1h", "4h"] as Drawing["intervals"] };
    expect(shownOnInterval(d, "1h")).toBe(true);
    expect(shownOnInterval(d, "1d")).toBe(false);
    expect(shownOnInterval({}, "1d")).toBe(true);
    expect(shownOnInterval({ intervals: [] }, "1h")).toBe(false);
  });

  it("offers quick picks around the chart's timeframe", () => {
    expect(intervalPreset("all", "1h")).toBeNull();
    expect(intervalPreset("only", "1h")).toEqual(["1h"]);
    expect(intervalPreset("up", "1d")).toEqual(["1d", "3d", "1w", "1M"]);
    expect(intervalPreset("down", "3m")).toEqual(["1m", "3m"]);
  });

  it("sums up where a drawing shows", () => {
    expect(intervalsSummary(undefined)).toBe("Every timeframe");
    expect(intervalsSummary([])).toBe("No timeframe");
    expect(intervalsSummary(["4h"])).toBe("4H only");
    expect(intervalsSummary(["1h", "4h"])).toBe("2 timeframes");
  });
});

describe("stored drawing fields from the settings dialog", () => {
  it("keeps a name, fee, qty decimals and timeframes when they are valid", () => {
    const raw = { id: "p", type: "long", points: [{ time: 1, price: 1 }], name: "  Swing  ", fee: 0.1, qtyDecimals: 2, intervals: ["4h", "1h"] };
    expect(normalizeDrawing(raw)).toMatchObject({ name: "Swing", fee: 0.1, qtyDecimals: 2, intervals: ["1h", "4h"] });
    const bad = normalizeDrawing({ ...raw, name: "  ", fee: 9, qtyDecimals: 1.5, intervals: "1h" });
    expect(bad?.name).toBeUndefined();
    expect(bad?.fee).toBeUndefined();
    expect(bad?.qtyDecimals).toBeUndefined();
    expect(bad?.intervals).toBeUndefined();
    expect(normalizeDrawing({ ...raw, name: "x".repeat(200) })?.name).toHaveLength(60);
  });

  it("reads a stamp drawing", () => {
    expect(normalizeDrawing({ id: "s", type: "stamp", points: [{ time: 1, price: 2 }], text: "🚀", width: 3 })).toEqual({ id: "s", type: "stamp", points: [{ time: 1, price: 2 }], text: "🚀", width: 3 });
  });

  it("knows when a draft differs from what is saved", () => {
    const a: Drawing = { id: "a", type: "trend", points: [{ time: 1, price: 1 }] };
    expect(changed(a, { ...a })).toBe(false);
    expect(changed(a, { ...a, color: "data-2" })).toBe(true);
  });

  it("opens the settings overlay titled with the drawing's name", () => {
    commitDrawings("SETTINGSUSDT", [{ id: "x", type: "rect", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], name: "Range box" }]);
    const open = vi.fn();
    openDrawingSettings(open, "SETTINGSUSDT", "x");
    expect(open).toHaveBeenCalledWith(SETTINGS_OVERLAY_ID, { symbol: "SETTINGSUSDT", id: "x", overlayTitle: "Range box: settings" });
    openDrawingSettings(open, "SETTINGSUSDT", "missing");
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("Quick bar placement", () => {
  it("turns a drag into fractions of the free space, kept inside the chart", () => {
    expect(dragSpot({ left: 100, top: 0 }, { dx: 50, dy: 30 }, { w: 300, h: 300 })).toEqual({ x: 0.5, y: 0.1 });
    expect(dragSpot({ left: 100, top: 0 }, { dx: 900, dy: -50 }, { w: 300, h: 300 })).toEqual({ x: 1, y: 0 });
    expect(dragSpot({ left: 0, top: 0 }, { dx: 10, dy: 10 }, { w: 0, h: 0 })).toEqual({ x: 0.5, y: 0 });
  });

  it("moves with the arrow keys and stays on the chart", () => {
    expect(nudgeSpot({ x: 0.5, y: 0 }, "ArrowDown", 0.1)).toEqual({ x: 0.5, y: 0.1 });
    expect(nudgeSpot({ x: 0.98, y: 0 }, "ArrowRight", 0.1)).toEqual({ x: 1, y: 0 });
    expect(nudgeSpot({ x: 0.5, y: 0 }, "Enter", 0.1)).toBeNull();
  });
});
