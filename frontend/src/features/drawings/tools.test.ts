import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chartPalette } from "@/lib/theme";
import type { Drawing } from "./model";
import { normalizeDrawing } from "./model";
import { DEFAULT_KEYMAP } from "./shortcuts";
import {
  ALERT_KEY,
  DRAWING_COLORS,
  GROUPS,
  TOOLS,
  colorValue,
  drawingName,
  fibColor,
  isAlertKey,
  isMenuKey,
  shortcutLabel,
  styleOf,
  toolDef,
  toolsIn,
} from "./tools";

const text = (color?: string): Drawing => ({ id: "t", type: "text", points: [], color });

describe("styleOf", () => {
  it("resolves an uncolored text drawing to the theme's chart text color", () => {
    expect(styleOf(text()).color).toBe(chartPalette().text);
  });

  it("keeps an explicit hex color from older saves", () => {
    expect(styleOf(text("#3b9eff")).color).toBe("#3b9eff");
  });

  it("resolves data-palette tokens through the theme palette, so colors follow light and dark", () => {
    const palette = { ...chartPalette(), data: ["#000001", "#000002", "#000003", "#000004", "#000005", "#000006", "#000007", "#000008"] };
    expect(styleOf(text("data-3"), palette).color).toBe("#000003");
    expect(styleOf({ id: "r", type: "rect", points: [] }, palette).color).toBe("#000004");
    expect(colorValue("data-8", palette)).toBe("#000008");
  });

  it("offers only theme tokens as swatches, and stores them", () => {
    expect(DRAWING_COLORS.every((c) => /^data-[1-8]$/.test(c))).toBe(true);
    expect(normalizeDrawing({ id: "x", type: "trend", points: [{ time: 1, price: 1 }], color: "data-5" })?.color).toBe("data-5");
    expect(normalizeDrawing({ id: "x", type: "trend", points: [{ time: 1, price: 1 }], color: "data-9" })?.color).toBeUndefined();
  });
});

describe("Fib colors", () => {
  it("come from the data palette, not hard-coded hex", () => {
    const palette = chartPalette();
    for (let i = 0; i < 11; i++) expect(palette.data).toContain(fibColor(palette, i));
    const src = readFileSync(new URL("./tools.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/#[0-9a-f]{6}/i);
  });
});

describe("tool catalogue and naming", () => {
  it("groups tools by trader intent", () => {
    expect(GROUPS.map((g) => g.label)).toEqual(["Lines", "Levels & Fibs", "Shapes & Marks", "Notes", "Trade planner"]);
    for (const g of GROUPS) expect(toolsIn(g.id).length).toBeGreaterThan(0);
  });

  it("has one trade planner tool in the rail; the short side stays readable for old drawings", () => {
    const planner = toolsIn("planner").filter((t) => t.label === "Trade planner");
    expect(planner.map((t) => t.id)).toEqual(["long"]);
    expect(toolDef("short").label).toBe("Trade planner");
    expect(drawingName({ id: "s", type: "short", points: [] })).toBe("Trade planner (Short)");
  });

  it("keeps 25+ rail tools", () => {
    expect(TOOLS.filter((t) => !t.hidden).length).toBeGreaterThanOrEqual(25);
  });

  it("uses our own tool names", () => {
    const labels = TOOLS.map((t) => t.label);
    expect(labels).toContain("Measure line");
    expect(labels).toContain("Fib projection");
    expect(labels).toContain("Range");
    expect(labels.join("|")).not.toMatch(/Info line|Trend-based|Date and price range|Long position|Short position/);
  });
});

describe("tool keys", () => {
  it("are single keys, never the Alt+letter scheme", () => {
    for (const t of TOOLS) if (t.key) expect(t.key.alt).toBeUndefined();
    const labels = Object.values(DEFAULT_KEYMAP).map(shortcutLabel);
    expect(labels.filter((l) => l.startsWith("Alt+"))).toEqual([]);
  });
});

describe("alert-at-crosshair shortcut", () => {
  const key = { altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, code: ALERT_KEY.code };

  it("is Alt+K, not the A-key chord used elsewhere", () => {
    expect(shortcutLabel(ALERT_KEY)).toBe("Alt+K");
    expect(ALERT_KEY.code).not.toBe("KeyA");
  });

  it("matches only the bare Alt chord", () => {
    expect(isAlertKey(key)).toBe(true);
    expect(isAlertKey({ ...key, shiftKey: true })).toBe(false);
    expect(isAlertKey({ ...key, ctrlKey: true })).toBe(false);
    expect(isAlertKey({ ...key, metaKey: true })).toBe(false);
    expect(isAlertKey({ ...key, altKey: false })).toBe(false);
  });
});

describe("chart menu keys", () => {
  const base = { key: "", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };

  it("opens on the Menu key and Shift+F10", () => {
    expect(isMenuKey({ ...base, key: "ContextMenu" })).toBe(true);
    expect(isMenuKey({ ...base, key: "F10", shiftKey: true })).toBe(true);
  });

  it("ignores plain F10 and modified chords", () => {
    expect(isMenuKey({ ...base, key: "F10" })).toBe(false);
    expect(isMenuKey({ ...base, key: "F10", shiftKey: true, ctrlKey: true })).toBe(false);
    expect(isMenuKey({ ...base, key: "ContextMenu", altKey: true })).toBe(false);
  });
});
