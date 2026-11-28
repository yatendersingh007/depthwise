import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChartPluginContext } from "@/lib/registry";
import { chartPalette } from "@/lib/theme";
import { cellFor } from "./cell";
import { chartKeysBlocked, inPanel, isTyping, undoOwnedElsewhere } from "./coords";
import { commitDrawings, drawingsFor, getDrawingsState, setTool } from "./store";

type Handler = (e: unknown) => void;
const handlers = new Map<string, Set<Handler>>();

beforeAll(() => {
  vi.stubGlobal("window", {
    addEventListener: (type: string, fn: Handler) => {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: Handler) => handlers.get(type)?.delete(fn),
    matchMedia: () => ({ matches: false }),
  });
});
afterAll(() => vi.unstubAllGlobals());

/** A stand-in element: `panel` makes closest() find a [data-panel] ancestor. */
const target = (tagName: string, panel = false) =>
  ({ tagName, isContentEditable: false, closest: (sel: string) => (panel && sel.includes("[data-panel]") ? {} : null) }) as unknown as EventTarget;

function keydown(key: string, code: string, t: unknown, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean }> = {}) {
  const e = { key, code, target: t, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, repeat: false, defaultPrevented: false, preventDefault() {}, ...mods };
  handlers.get("keydown")?.forEach((fn) => fn(e));
}

async function mount(symbol: string) {
  const { mountDrawings } = await import("./controller");
  const ts = { width: () => 500, logicalToCoordinate: (l: number) => l * 10, coordinateToLogical: (x: number) => x / 10 };
  const chart = { timeScale: () => ts, panes: () => [{ getHeight: () => 300 }], applyOptions() {} };
  const series = { attachPrimitive() {}, detachPrimitive() {}, priceToCoordinate: (p: number) => 300 - p, coordinateToPrice: (y: number) => 300 - y };
  const el = {
    addEventListener() {},
    removeEventListener() {},
    contains: () => false,
    classList: { toggle() {}, remove() {} },
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    clientWidth: 500,
    clientHeight: 300,
  };
  const ctx = {
    chart,
    mainSeries: series,
    container: el,
    symbol,
    interval: "1h",
    theme: "dark",
    palette: chartPalette(),
    active: true,
    dataVersion: 0,
    candles: () => [],
    onBar: () => () => {},
    setCandles() {},
    panes: {},
  } as unknown as ChartPluginContext;
  const inst = mountDrawings(ctx);
  return { inst, cell: cellFor(chart as unknown as ChartPluginContext["chart"]) };
}

describe("chart keys and panels", () => {
  it("treats keys inside a panel, dialog or field as theirs", () => {
    expect(inPanel(target("TR", true))).toBe(true);
    expect(inPanel(target("BUTTON"))).toBe(false);
    expect(isTyping(target("INPUT"))).toBe(true);
    expect(chartKeysBlocked(target("TD", true))).toBe(true);
    expect(chartKeysBlocked(null)).toBe(false);
  });

  it("leaves Ctrl+Z to a panel with its own history, but not to the Drawings panel", () => {
    const inDrawingsPanel = { tagName: "BUTTON", closest: (sel: string) => (sel.includes("data-panel") ? {} : null) } as unknown as EventTarget;
    const inScreener = { tagName: "TR", closest: (sel: string) => (sel === '[data-panel="drawings"]' ? null : sel.includes("data-panel") ? {} : null) } as unknown as EventTarget;
    expect(undoOwnedElsewhere(inScreener)).toBe(true);
    expect(undoOwnedElsewhere(inDrawingsPanel)).toBe(false);
    expect(undoOwnedElsewhere(target("BODY"))).toBe(false);
  });

  it("Delete in a [data-panel] row leaves the selected drawing alone; on the chart it removes it", async () => {
    const symbol = "KEYSUSDT";
    const { inst, cell } = await mount(symbol); // mounting reads saved drawings, so add ours after
    try {
      commitDrawings(symbol, [{ id: "d1", type: "trend", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }] }]);
      cell.select("d1");

      keydown("Delete", "Delete", target("TR", true));
      expect(drawingsFor(symbol).map((d) => d.id)).toEqual(["d1"]);
      keydown("Backspace", "Backspace", target("TD", true));
      expect(drawingsFor(symbol)).toHaveLength(1);

      keydown("Delete", "Delete", target("BODY"));
      expect(drawingsFor(symbol)).toHaveLength(0);
    } finally {
      inst.destroy?.();
    }
  });

  it("Shift+E arms the eraser and again puts it away; the new tool keys arm their tools", async () => {
    const { inst } = await mount("ERASEUSDT");
    try {
      setTool("cursor");
      keydown("E", "KeyE", target("BODY"), { shiftKey: true });
      expect(getDrawingsState().tool).toBe("eraser");
      keydown("E", "KeyE", target("BODY"), { shiftKey: true });
      expect(getDrawingsState().tool).toBe("cursor");
      keydown("z", "KeyZ", target("BODY"));
      expect(getDrawingsState().tool).toBe("stamp");
      keydown("y", "KeyY", target("BODY"));
      expect(getDrawingsState().tool).toBe("fibChannel");
      keydown("Escape", "Escape", target("BODY"));
      setTool("cursor");
    } finally {
      inst.destroy?.();
    }
  });

  it("Esc is layered: the first one puts an armed tool away and keeps the selection, the next clears it", async () => {
    const symbol = "ESCUSDT";
    const { inst, cell } = await mount(symbol);
    try {
      commitDrawings(symbol, [{ id: "d1", type: "trend", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }] }]);
      cell.select("d1");
      setTool("trend");
      keydown("Escape", "Escape", target("BODY"));
      expect(getDrawingsState().tool).toBe("cursor");
      expect(cell.ui.selected).toBe("d1");
      keydown("Escape", "Escape", target("BODY"));
      expect(cell.ui.selected).toBeNull();
    } finally {
      inst.destroy?.();
    }
  });

  it("a drawing kept off this timeframe can't be deleted from the chart", async () => {
    const symbol = "TFUSDT";
    const { inst, cell } = await mount(symbol); // the mock chart is on 1h
    try {
      commitDrawings(symbol, [
        { id: "d4h", type: "trend", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], intervals: ["4h"] },
        { id: "d1h", type: "trend", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], intervals: ["1h"] },
      ]);
      cell.select("d4h");
      keydown("Delete", "Delete", target("BODY"));
      expect(drawingsFor(symbol).map((d) => d.id)).toEqual(["d4h", "d1h"]);
      cell.select("d1h");
      keydown("Delete", "Delete", target("BODY"));
      expect(drawingsFor(symbol).map((d) => d.id)).toEqual(["d4h"]);
    } finally {
      inst.destroy?.();
    }
  });

  it("arms a tool with its single key on the chart, not from a panel or with Alt", async () => {
    const { inst } = await mount("ARMUSDT");
    try {
      setTool("cursor");
      keydown("l", "KeyL", target("TR", true));
      expect(getDrawingsState().tool).toBe("cursor");
      keydown("l", "KeyL", target("BODY"));
      expect(getDrawingsState().tool).toBe("trend");
      keydown("l", "KeyL", target("BODY"));
      expect(getDrawingsState().tool).toBe("cursor");
      keydown("t", "KeyT", target("BODY"), { ctrlKey: true });
      expect(getDrawingsState().tool).toBe("cursor");
    } finally {
      inst.destroy?.();
    }
  });
});
