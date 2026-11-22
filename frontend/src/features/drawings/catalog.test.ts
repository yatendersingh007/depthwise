import { describe, expect, it } from "vitest";
import type { Drawing } from "./model";
import { CANVAS_ACTIONS, CHART_ACTIONS, DEFAULT_KEYMAP, KEYMAP_TOOLS } from "./shortcuts";
import {
  CURSOR_STYLES,
  GROUPS,
  STAMP_SETS,
  STICKERS,
  TOOLS,
  describeStyle,
  drawingName,
  isDrawingTool,
  isKnownStamp,
  isSticker,
  patchFor,
  searchTools,
  sectionsOf,
  shortcutLabel,
  stampName,
  styleFieldsFor,
  stylePatchOf,
  toolName,
} from "./tools";

const rail = TOOLS.filter((t) => !t.hidden);

describe("one-line help per tool", () => {
  it("gives every tool a single sentence or two that says what it does and how to place it", () => {
    for (const t of TOOLS) {
      expect(t.help.length, t.id).toBeGreaterThan(20);
      expect(t.help.length, t.id).toBeLessThanOrEqual(110);
      expect(t.help, t.id).not.toMatch(/\n/);
      // The recipe: every help line names the gesture.
      expect(t.help, t.id).toMatch(/click|press|drag|pick/i);
    }
  });

  it("describes the pointer styles and never reuses another product's wording", () => {
    expect(CURSOR_STYLES.map((c) => c.id)).toEqual(["cross", "dot", "arrow"]);
    const copy = [...TOOLS.map((t) => `${t.label} ${t.help}`), ...CURSOR_STYLES.map((c) => `${c.label} ${c.help}`)].join(" | ");
    expect(copy).not.toMatch(/Demonstration|Magic|Keep drawing|Long position|Short position|Join for free/);
  });
});

describe("flyout sections", () => {
  it("splits every group into named sections, each tool in exactly one", () => {
    for (const g of GROUPS) {
      const sections = sectionsOf(g.id);
      expect(sections.length).toBeGreaterThan(0);
      const ids = sections.flatMap((s) => s.tools.map((t) => t.id));
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(rail.filter((t) => t.group === g.id).map((t) => t.id));
      // No section heading repeats inside a group (tools of a section sit together).
      expect(new Set(sections.map((s) => s.title)).size).toBe(sections.length);
    }
  });

  it("puts Fibonacci tools together and the stamp under its own heading", () => {
    expect(sectionsOf("levels")[0]).toMatchObject({ title: "Fibonacci" });
    expect(sectionsOf("levels")[0].tools.map((t) => t.id)).toEqual(["fib", "fibExt", "fibChannel", "fibTime"]);
    expect(sectionsOf("notes").find((s) => s.title === "Stamps")?.tools.map((t) => t.id)).toEqual(["stamp"]);
  });
});

describe("flyout search", () => {
  it("leaves only Fib tools for 'fib'", () => {
    const ids = searchTools("fib").map((t) => t.id);
    expect(ids).toEqual(["fib", "fibExt", "fibChannel", "fibTime"]);
  });

  it("ranks names that start with the query first, then words inside names, then help text", () => {
    expect(searchTools("range")[0].id).toBe("measure"); // "Range" itself
    expect(searchTools("range").map((t) => t.id)).toEqual(expect.arrayContaining(["priceRange", "dateRange"]));
    expect(searchTools("line")[0].id).toBe("trend"); // a word of "Trend line" starts with it
    // "zone" is only in help and names ("Fib time zones"), never matched by nothing.
    expect(searchTools("zone").map((t) => t.id)).toContain("fibTime");
  });

  it("matches every word, folds case and the × sign, and hides the planner's short side", () => {
    expect(searchTools("HORIZONTAL ray").map((t) => t.id)).toEqual(["hray"]);
    expect(searchTools("1x1").map((t) => t.id)).toEqual(["gannFan"]);
    expect(searchTools("trade").map((t) => t.id)).toEqual(["long"]);
    expect(searchTools("").length).toBe(0);
    expect(searchTools("rsi").length).toBe(0);
  });
});

describe("default keys", () => {
  it("gives every rail tool a single key, each one used once", () => {
    for (const t of KEYMAP_TOOLS) expect(DEFAULT_KEYMAP[t.id], t.id).not.toBeNull();
    const labels = Object.values(DEFAULT_KEYMAP).filter(Boolean).map(shortcutLabel);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.every((l) => !l.startsWith("Alt+") && !l.startsWith("Ctrl+"))).toBe(true);
  });

  it("has an eraser key among the canvas keys, apart from the chart keys", () => {
    expect(CANVAS_ACTIONS.map((a) => a.id)).toContain("eraser");
    const chartCodes = CHART_ACTIONS.map((a) => shortcutLabel(a.key));
    expect(chartCodes).not.toContain(shortcutLabel(DEFAULT_KEYMAP.eraser));
  });

  it("does not take the keys other features rely on (Q stays free for the analyst chord's letter)", () => {
    const codes = Object.values(DEFAULT_KEYMAP).filter((b) => b && !b.shift).map((b) => b!.code);
    expect(codes).not.toContain("KeyQ");
  });
});

describe("tool kinds", () => {
  it("tells drawing tools from the cursor, alert and eraser", () => {
    expect(isDrawingTool("trend")).toBe(true);
    expect(isDrawingTool("stamp")).toBe(true);
    for (const t of ["cursor", "alert", "eraser"] as const) expect(isDrawingTool(t)).toBe(false);
  });
});

describe("stamps", () => {
  it("offers emoji and word stickers, telling them apart", () => {
    expect(STAMP_SETS.flatMap((s) => s.items).length).toBeGreaterThanOrEqual(20);
    for (const s of STAMP_SETS.flatMap((x) => x.items)) {
      expect(isSticker(s.glyph), s.name).toBe(false);
      expect(isKnownStamp(s.glyph)).toBe(true);
    }
    for (const w of STICKERS) expect(isSticker(w)).toBe(true);
    expect(isKnownStamp("not a stamp")).toBe(false);
  });

  it("names a stamp drawing by what it shows", () => {
    const d: Drawing = { id: "s", type: "stamp", points: [{ time: 1, price: 1 }], text: "🚀" };
    expect(stampName("🚀")).toBe("Rocket");
    expect(drawingName(d)).toBe("Stamp: Rocket");
    expect(drawingName({ ...d, text: "Breakout" })).toBe("Stamp: Breakout");
  });
});

describe("names", () => {
  it("prefers the name given in the object tree, and keeps the tool's name apart", () => {
    const d: Drawing = { id: "t", type: "trend", points: [], text: "Support" };
    expect(drawingName(d)).toBe("Trend line: Support");
    expect(drawingName({ ...d, name: "Weekly floor" })).toBe("Weekly floor");
    expect(toolName({ ...d, name: "Weekly floor" })).toBe("Trend line");
  });
});

describe("style fields and presets", () => {
  it("offers only the fields a tool draws with", () => {
    expect(styleFieldsFor("trend")).toEqual(["color", "width", "dash"]);
    expect(styleFieldsFor("rect")).toEqual(["color", "width", "dash", "fill"]);
    expect(styleFieldsFor("fib")).toEqual([]);
    expect(styleFieldsFor("text")).toEqual(["color", "width"]);
    expect(styleFieldsFor("stamp")).toEqual(["color", "width"]);
  });

  it("copies only the style a drawing sets, and drops fields a tool does not use", () => {
    const d: Drawing = { id: "r", type: "rect", points: [], color: "data-2", fill: 0.3, text: "x" };
    expect(stylePatchOf(d)).toEqual({ color: "data-2", fill: 0.3 });
    expect(patchFor("trend", { color: "data-2", fill: 0.3, dash: "dashed" })).toEqual({ color: "data-2", dash: "dashed" });
  });

  it("describes a look in words", () => {
    expect(describeStyle("rect", { color: "data-3", width: 2, dash: "dashed", fill: 0.2 })).toBe("Gold · 2px · dashed · fill 20%");
    expect(describeStyle("text", { width: 3 })).toBe("size L");
    expect(describeStyle("trend", {})).toBe("Tool defaults");
  });
});
