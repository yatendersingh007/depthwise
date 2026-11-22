import { describe, expect, it } from "vitest";
import { indicatorDef } from "@/lib/indicatorCatalog";
import type { IndicatorInstance } from "@/lib/indicatorModel";
import { ALERT_INDICATOR_EVENT, requestIndicatorAlert, type AlertIndicatorDetail } from "./alertHandoff";
import { isDeleteKey, legendKey } from "./legendKeys";
import { STARTER_SETS, addIndicator, libraryKey, libraryRows, librarySections, starterInstances, type LibraryFocus } from "./pickerLogic";

/**
 * A keyboard-only session in the library, driven through the same pure functions the picker uses:
 * type a query, move with the arrows, add with Enter. Returns the chart's list afterwards.
 */
function keyboardSession(query: string, keys: string[], favorites: string[] = [], recent: string[] = []) {
  let list: IndicatorInstance[] = [];
  let focus: LibraryFocus = { at: "search" };
  let closed = false;
  const rows = libraryRows(librarySections(query, "all", favorites, undefined, recent));
  for (const key of keys) {
    const r = libraryKey(key, focus, rows.length);
    if (r.kind === "focus") focus = r.focus;
    else if (r.kind === "add") list = addIndicator(list, rows[r.index].type).list;
    else if (r.kind === "close") closed = true;
  }
  return { list, focus, closed };
}

describe("keyboard-only add (indicators-4)", () => {
  it('typing "rsi" then Enter adds RSI', () => {
    const { list } = keyboardSession("rsi", ["Enter"]);
    expect(list.map((i) => i.type)).toEqual(["rsi"]);
  });

  it("ArrowDown walks the results and Enter adds the focused one; the picker stays open for more", () => {
    const rows = libraryRows(librarySections("ma", "all", []));
    const { list, focus, closed } = keyboardSession("ma", ["ArrowDown", "ArrowDown", "Enter", "ArrowUp", "Enter"]);
    expect(list.map((i) => i.type)).toEqual([rows[1].type, rows[0].type]);
    expect(focus).toEqual({ at: "row", index: 0 });
    expect(closed).toBe(false);
  });

  it("Up from the first row returns to the search box; Home/End jump; Escape closes", () => {
    expect(keyboardSession("ema", ["ArrowDown", "ArrowUp"]).focus).toEqual({ at: "search" });
    const n = libraryRows(librarySections("", "all", [])).length;
    expect(keyboardSession("", ["ArrowDown", "End"]).focus).toEqual({ at: "row", index: n - 1 });
    expect(keyboardSession("", ["ArrowDown", "End", "ArrowDown"]).focus).toEqual({ at: "row", index: n - 1 });
    expect(keyboardSession("", ["ArrowDown", "End", "Home"]).focus).toEqual({ at: "row", index: 0 });
    expect(keyboardSession("rsi", ["Escape"]).closed).toBe(true);
  });

  it("Enter on an empty result list does nothing", () => {
    expect(keyboardSession("zzzzqqq", ["Enter", "ArrowDown", "Enter"]).list).toEqual([]);
  });

  it("adding the same type twice by keyboard gives two instances", () => {
    expect(keyboardSession("ema", ["Enter", "Enter"]).list).toHaveLength(2);
  });
});

describe("Recent group (indicators-g1)", () => {
  it("sits after Favorites and before the categories, newest first", () => {
    const sections = librarySections("", "all", ["bb"], undefined, ["macd", "rsi", "nope"]);
    expect(sections.map((s) => s.id).slice(0, 2)).toEqual(["favorites", "recent"]);
    expect(sections[1].items.map((m) => m.def.type)).toEqual(["macd", "rsi"]);
  });

  it("is not shown while searching or without history", () => {
    expect(librarySections("rsi", "all", [], undefined, ["macd"]).some((s) => s.id === "recent")).toBe(false);
    expect(librarySections("", "all", [], undefined, []).some((s) => s.id === "recent")).toBe(false);
  });
});

describe("starter sets (indicators-26)", () => {
  it("cover trend, momentum, volatility and volume with real indicators", () => {
    expect(STARTER_SETS.map((s) => s.name)).toEqual(["Trend", "Momentum", "Volatility", "Volume"]);
    for (const set of STARTER_SETS) {
      expect(set.items.every((i) => indicatorDef(i.type))).toBe(true);
      const list = starterInstances(set);
      expect(list).toHaveLength(set.items.length);
      expect(new Set(list.map((i) => i.id)).size).toBe(list.length);
    }
    expect(starterInstances(STARTER_SETS[0])[0].params.period).toBe(21);
  });
});

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}, tagName = "BUTTON") => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
  target: { tagName } as unknown as EventTarget,
});

describe("legend keys (indicators-17)", () => {
  it("Delete or Backspace removes the selected indicator, never while typing", () => {
    expect(legendKey(key("Delete"), true)).toBe("remove");
    expect(legendKey(key("Backspace"), true)).toBe("remove");
    expect(legendKey(key("Delete"), false)).toBeNull();
    expect(legendKey(key("Delete", {}, "INPUT"), true)).toBeNull();
    expect(legendKey(key("Delete", { ctrlKey: true }), true)).toBeNull();
    expect(isDeleteKey(key("Delete", {}, "SELECT"))).toBe(false);
  });

  it("Ctrl+Z undoes; Ctrl+Y and Ctrl+Shift+Z redo", () => {
    expect(legendKey(key("z", { ctrlKey: true }), false)).toBe("undo");
    expect(legendKey(key("Z", { metaKey: true }), false)).toBe("undo");
    expect(legendKey(key("y", { ctrlKey: true }), false)).toBe("redo");
    expect(legendKey(key("Z", { ctrlKey: true, shiftKey: true }), false)).toBe("redo");
    expect(legendKey(key("z", { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(legendKey(key("z"), false)).toBeNull();
  });
});

describe("alert on this indicator (indicators-16)", () => {
  const detail = { instance: { id: "i1" }, label: "RSI 14", symbol: "BTCUSDT", interval: "1h", outputs: [], values: {} } as unknown as AlertIndicatorDetail;

  it("dispatches a cancelable event and reports whether a receiver took it", () => {
    const target = new EventTarget();
    expect(requestIndicatorAlert(detail, target)).toBe(false);
    let got: AlertIndicatorDetail | null = null;
    target.addEventListener(ALERT_INDICATOR_EVENT, (e) => {
      got = (e as CustomEvent<AlertIndicatorDetail>).detail;
      e.preventDefault();
    });
    expect(requestIndicatorAlert(detail, target)).toBe(true);
    expect(got).toBe(detail);
  });
});
