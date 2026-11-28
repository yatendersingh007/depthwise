import { describe, expect, it } from "vitest";
import { DEFAULT_INDICATORS } from "../../lib/indicatorModel";
import type { ChartConfig } from "../../lib/types";
import {
  DEFAULT_SYNC,
  MIN_TRACK,
  allLinked,
  copyOf,
  duplicateLayout,
  edgeAt,
  editedAgo,
  equalSizes,
  isEven,
  layoutDirty,
  layoutSubtitle,
  linksForNewGrid,
  listLayouts,
  makeLayout,
  moveEdge,
  noLinks,
  normalizeSizes,
  restoreLayouts,
  sizesFor,
  toggleFavorite,
  trackTemplate,
  type LayoutsState,
  type SavedLayout,
} from "./layouts/model";

const cfg = (symbol: string, interval: ChartConfig["interval"] = "1h"): ChartConfig => ({
  symbol,
  interval,
  indicators: [...DEFAULT_INDICATORS],
  chartType: "candles",
  scale: "normal",
});

const layout = (name: string, patch: Partial<SavedLayout> = {}): SavedLayout => ({ ...makeLayout(name, "1", [cfg("BTCUSDT")], 0), ...patch });

describe("new grids share crosshair and range by default", () => {
  it("defaults to crosshair + visible range, not symbol", () => {
    expect(DEFAULT_SYNC).toEqual({ symbol: false, interval: false, crosshair: true, time: true, align: false });
  });

  it("starts a new multi-chart layout with its charts linked", () => {
    expect(makeLayout("Grid", "4", [cfg("A"), cfg("B"), cfg("C"), cfg("D")], 0).links).toEqual([1, 1, 1, 1, null, null, null, null]);
    expect(makeLayout("One", "1", [cfg("A")], 0).links).toEqual(noLinks());
  });

  it("links every cell when one chart grows into a grid", () => {
    expect(linksForNewGrid("1", "4", noLinks(), DEFAULT_SYNC)).toEqual(allLinked("4"));
    // Not when cells already have links, the grid was already multi-chart, or symbols are synced.
    expect(linksForNewGrid("1", "4", [2, ...noLinks().slice(1)], DEFAULT_SYNC)).toBeNull();
    expect(linksForNewGrid("2", "4", noLinks(), DEFAULT_SYNC)).toBeNull();
    expect(linksForNewGrid("4", "1", noLinks(), DEFAULT_SYNC)).toBeNull();
    expect(linksForNewGrid("1", "4", noLinks(), { ...DEFAULT_SYNC, symbol: true })).toBeNull();
    expect(linksForNewGrid("1", "2", noLinks(), { ...DEFAULT_SYNC, interval: true })).toBeNull();
  });

  it("restores old saves with the new options filled in", () => {
    const s = restoreLayouts({
      items: [{ id: "a", name: "Old", grid: "2", charts: [cfg("BTCUSDT")], sync: { symbol: true, time: "yes" }, favorite: true, sizes: { "2": { cols: [3, 1], rows: [1] } } }],
      autosave: false,
      sort: "name",
    });
    const l = s!.items[0];
    expect(l.sync).toEqual({ ...DEFAULT_SYNC, symbol: true });
    expect(l.favorite).toBe(true);
    expect(l.sizes["2"]?.cols).toEqual([0.75, 0.25]);
    expect(s!.autosave).toBe(false);
    expect(s!.sort).toBe("name");
    const fresh = restoreLayouts({ items: [{ id: "b", name: "New", grid: "1", charts: [] }] })!;
    expect(fresh.autosave).toBe(true);
    expect(fresh.sort).toBe("recent");
    expect(fresh.items[0].favorite).toBe(false);
    expect(fresh.items[0].sizes).toEqual({});
  });
});

describe("grid track sizes", () => {
  it("splits evenly by default", () => {
    expect(equalSizes("8")).toEqual({ cols: [0.25, 0.25, 0.25, 0.25], rows: [0.5, 0.5] });
    expect(isEven(equalSizes("6"))).toBe(true);
    expect(isEven({ cols: [0.6, 0.4], rows: [1] })).toBe(false);
  });

  it("moves one edge and keeps both neighbours above the minimum", () => {
    const cols = [1 / 3, 1 / 3, 1 / 3];
    const moved = moveEdge(cols, 1, 0.5);
    expect(moved[0]).toBeCloseTo(0.5);
    expect(moved[1]).toBeCloseTo(1 / 6);
    expect(moved[2]).toBeCloseTo(1 / 3);
    expect(moved.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    // Dragged past the neighbour: it keeps MIN_TRACK.
    const squeezed = moveEdge(cols, 1, 0.99);
    expect(squeezed[1]).toBeCloseTo(MIN_TRACK);
    expect(moveEdge(cols, 1, -1)[0]).toBeCloseTo(MIN_TRACK);
    // Out-of-range edges change nothing.
    expect(moveEdge(cols, 0, 0.5)).toEqual(cols);
    expect(moveEdge(cols, 3, 0.5)).toEqual(cols);
    expect(edgeAt([0.2, 0.3, 0.5], 2)).toBeCloseTo(0.5);
  });

  it("validates stored sizes for the grid they belong to", () => {
    expect(normalizeSizes({ cols: [1, 1], rows: [1] }, "2")).toEqual({ cols: [0.5, 0.5], rows: [1] });
    expect(normalizeSizes({ cols: [1, 1, 1], rows: [1] }, "2")).toBeNull(); // wrong track count
    expect(normalizeSizes({ cols: [1, -1], rows: [1] }, "2")).toBeNull();
    expect(normalizeSizes(null, "2")).toBeNull();
    const tiny = normalizeSizes({ cols: [0.99, 0.01], rows: [1] }, "2")!;
    expect(Math.min(...tiny.cols)).toBeGreaterThan(MIN_TRACK - 0.02);
  });

  it("writes CSS tracks and falls back to even sizes", () => {
    expect(trackTemplate([0.25, 0.75])).toBe("minmax(0, 0.25fr) minmax(0, 0.75fr)");
    const l = layout("A", { sizes: { "2": { cols: [0.7, 0.3], rows: [1] } } });
    expect(sizesFor(l, "2").cols).toEqual([0.7, 0.3]);
    expect(sizesFor(l, "4")).toEqual(equalSizes("4"));
  });
});

describe("unsaved changes", () => {
  it("compares the grid on screen with the saved layout", () => {
    const l = makeLayout("A", "2", [cfg("BTCUSDT"), cfg("ETHUSDT")], 0);
    expect(layoutDirty(l, "2", [cfg("BTCUSDT"), cfg("ETHUSDT")])).toBe(false);
    expect(layoutDirty(l, "4", l.charts)).toBe(true);
    expect(layoutDirty(l, "2", [cfg("BTCUSDT", "4h"), cfg("ETHUSDT")])).toBe(true);
  });
});

describe("layout list", () => {
  const items = [
    layout("Swing", { updatedAt: 3, charts: [cfg("ETHUSDT")] }),
    layout("alpha scalp", { updatedAt: 1 }),
    layout("Beta", { updatedAt: 2, favorite: true }),
    layout("Layout 10", { updatedAt: 0 }),
    layout("Layout 2", { updatedAt: 0 }),
  ];

  it("puts stars first, then recent or by name", () => {
    expect(listLayouts(items, "", "recent").map((l) => l.name)).toEqual(["Beta", "Swing", "alpha scalp", "Layout 10", "Layout 2"]);
    expect(listLayouts(items, "", "name").map((l) => l.name)).toEqual(["Beta", "alpha scalp", "Layout 2", "Layout 10", "Swing"]);
  });

  it("finds layouts by name or symbol, every word in any order", () => {
    expect(listLayouts(items, "eth", "recent").map((l) => l.name)).toEqual(["Swing"]);
    expect(listLayouts(items, "scalp ALPHA", "recent").map((l) => l.name)).toEqual(["alpha scalp"]);
    expect(listLayouts(items, "nothing", "recent")).toEqual([]);
  });

  it("stars without counting as an edit", () => {
    const s: LayoutsState = { activeId: items[0].id, items, countdown: true, autosave: true, sort: "recent" };
    const next = toggleFavorite(s, items[0].id);
    expect(next.items[0].favorite).toBe(true);
    expect(next.items[0].updatedAt).toBe(3);
    expect(toggleFavorite(next, items[0].id).items[0].favorite).toBe(false);
  });

  it("describes each layout: lead chart, chart count and age", () => {
    const now = Date.UTC(2026, 10, 22, 12);
    expect(editedAgo(now - 30_000, now)).toBe("just now");
    expect(editedAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(editedAgo(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(editedAgo(now - 2 * 86_400_000, now)).toBe("2 d ago");
    expect(editedAgo(Date.UTC(2025, 0, 2), now)).toBe("2025-01-02");
    const grid = makeLayout("G", "4", [cfg("BTCUSDT", "4h"), cfg("ETHUSDT"), cfg("SOLUSDT"), cfg("XRPUSDT")], now - 3600_000);
    expect(layoutSubtitle(grid, now)).toBe("BTCUSDT 4h +3 · edited 1 h ago");
  });
});

describe("duplicating a layout copies that layout, not the screen (round 3)", () => {
  const state = (): LayoutsState => {
    const a = makeLayout("A", "1", [cfg("ETHUSDT")], 1);
    const b = makeLayout("B", "1", [cfg("SOLUSDT")], 2);
    return { items: [a, b], activeId: b.id, autosave: true } as unknown as LayoutsState;
  };
  const screen = { grid: "1" as const, charts: [cfg("BNBUSDT")] };

  it("a layout that is not active is copied as saved: its own symbol, whatever is on screen", () => {
    const s = state();
    const copy = copyOf(s, s.items[0].id, 10, screen)!;
    expect(copy.charts[0].symbol).toBe("ETHUSDT");
    expect(copy.name).toBe("A copy");
    expect(copy.id).not.toBe(s.items[0].id);
  });

  it("the active layout is copied from the screen (its unsaved edits are what the user means)", () => {
    const s = state();
    expect(copyOf(s, s.activeId, 10, screen)!.charts[0].symbol).toBe("BNBUSDT");
    expect(copyOf(s, s.activeId, 10)!.charts[0].symbol).toBe("SOLUSDT");
  });

  it("the copy is active and the source is untouched; an unknown id copies nothing", () => {
    const s = state();
    const next = duplicateLayout(s, s.items[0].id, 10, screen);
    expect(next.items).toHaveLength(3);
    expect(next.activeId).toBe(next.items[2].id);
    expect(next.items[0].charts[0].symbol).toBe("ETHUSDT");
    expect(copyOf(s, "nope", 10)).toBeNull();
    expect(duplicateLayout(s, "nope", 10)).toBe(s);
  });
});
