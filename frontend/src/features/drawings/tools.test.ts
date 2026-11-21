import { describe, expect, it } from "vitest";
import { chartPalette } from "@/lib/theme";
import type { Drawing } from "./model";
import { ALERT_KEY, DRAWING_COLORS, HIDE_ALL_KEY, MAGNET_KEY, TOOLS, isAlertKey, isHideAllKey, isMenuKey, shortcutLabel, styleOf } from "./tools";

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

describe("alert-at-crosshair shortcut", () => {
  const key = { altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, code: ALERT_KEY.code };

  it("is Alt+K, not the Alt+A chord used elsewhere", () => {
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

  it("doesn't collide with a tool, magnet or hide binding", () => {
    const taken = [...TOOLS.flatMap((t) => (t.key ? [t.key] : [])), MAGNET_KEY, HIDE_ALL_KEY].map(shortcutLabel);
    expect(taken).not.toContain(shortcutLabel(ALERT_KEY));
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
