import { describe, expect, it } from "vitest";
import { chartPalette } from "@/lib/theme";
import type { Drawing } from "./model";
import { ALERT_KEY, DRAWING_COLORS, HIDE_ALL_KEY, MAGNET_KEY, TOOLS, isHideAllKey, shortcutLabel, styleOf } from "./tools";

const text = (color?: string): Drawing => ({ id: "t", type: "text", points: [], color });

describe("styleOf", () => {
  it("resolves an uncolored text drawing to the theme's chart text color", () => {
    expect(styleOf(text()).color).toBe(chartPalette().text);
  });

  it("keeps an explicit color", () => {
    expect(styleOf(text("#3b9eff")).color).toBe("#3b9eff");
  });

  it("offers no near-white swatch that vanishes on the light chart", () => {
    expect(DRAWING_COLORS).not.toContain("#e5e7eb");
  });
});

describe("hide-everything shortcut", () => {
  const key = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: "KeyO" };

  it("matches Alt+Shift+O only", () => {
    expect(shortcutLabel(HIDE_ALL_KEY)).toBe("Alt+Shift+O");
    expect(isHideAllKey(key)).toBe(true);
    expect(isHideAllKey({ ...key, shiftKey: false })).toBe(false);
    expect(isHideAllKey({ ...key, ctrlKey: true })).toBe(false);
  });

  it("doesn't collide with a tool, alert or magnet binding", () => {
    const taken = [...TOOLS.flatMap((t) => (t.key ? [t.key] : [])), ALERT_KEY, MAGNET_KEY].map(shortcutLabel);
    expect(taken).not.toContain(shortcutLabel(HIDE_ALL_KEY));
  });
});
