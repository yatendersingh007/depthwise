import { describe, expect, it } from "vitest";
import { DEFAULT_KEYMAP, SHORTCUTS_KEY, actionFor, isDrawingAction, normalizeKeymap, rebind, resolveKeymap, shortcutSections } from "./shortcuts";
import { ALERT_KEY, shortcutLabel } from "./tools";

const press = (code: string, mods: Partial<{ shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; repeat: boolean }> = {}) => ({
  code,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

describe("keymap", () => {
  const km = resolveKeymap({});

  it("arms tools with single keys and Shift variants", () => {
    expect(actionFor(press("KeyL"), km)).toBe("trend");
    expect(actionFor(press("KeyH"), km)).toBe("hline");
    expect(actionFor(press("KeyH", { shiftKey: true }), km)).toBe("hray");
    expect(actionFor(press("KeyP"), km)).toBe("long");
    expect(actionFor(press("KeyG"), km)).toBe("snap");
  });

  it("leaves Ctrl, Cmd and Alt chords and auto-repeat alone", () => {
    expect(actionFor(press("KeyL", { ctrlKey: true }), km)).toBeNull();
    expect(actionFor(press("KeyZ", { metaKey: true }), km)).toBeNull();
    expect(actionFor(press("KeyT", { altKey: true }), km)).toBeNull();
    expect(actionFor(press("KeyL", { repeat: true }), km)).toBeNull();
    expect(actionFor(press("Delete"), km)).toBeNull();
    expect(actionFor(press("Slash", { shiftKey: true }), km)).toBeNull();
  });

  it("binds no key to two actions by default", () => {
    const labels = Object.values(DEFAULT_KEYMAP)
      .map(shortcutLabel)
      .filter(Boolean);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("rebinds a key, taking it from the action that had it", () => {
    const { keymap, moved } = rebind({}, "ellipse", { code: "KeyL" });
    const next = resolveKeymap(keymap);
    expect(moved).toBe("trend");
    expect(actionFor(press("KeyL"), next)).toBe("ellipse");
    expect(next.trend).toBeNull();
    expect(actionFor(press("KeyE"), next)).toBeNull();
  });

  it("clears a key and drops overrides that match the default", () => {
    const cleared = rebind({}, "trend", null).keymap;
    expect(resolveKeymap(cleared).trend).toBeNull();
    expect(rebind(cleared, "trend", { code: "KeyL" }).keymap).toEqual({});
  });

  it("validates stored overrides", () => {
    expect(normalizeKeymap({ trend: { code: "KeyQ" }, nope: { code: "KeyW" }, ray: { code: "Escape" } })).toEqual({ trend: { code: "KeyQ" } });
    // A key stored twice keeps its first action only.
    const dup = normalizeKeymap({ ellipse: { code: "KeyL" } });
    expect(resolveKeymap(dup).ellipse === null || resolveKeymap(dup).trend === null).toBe(true);
    expect(normalizeKeymap("junk")).toEqual({});
  });
});

describe("chart keys of other features", () => {
  const km = resolveKeymap({});

  it("uses our own defaults: Shift+I for indicators, comma / period / K for Rewind", () => {
    expect(actionFor(press("KeyI", { shiftKey: true }), km)).toBe("indicators");
    expect(actionFor(press("KeyI"), km)).toBe("info");
    expect(actionFor(press("Comma"), km)).toBe("rewindBack");
    expect(actionFor(press("Period"), km)).toBe("rewindStep");
    expect(actionFor(press("KeyK"), km)).toBe("rewindPlay");
  });

  it("does not bind slash or Shift+arrow chords", () => {
    expect(actionFor(press("Slash"), km)).toBeNull();
    for (const code of ["ArrowRight", "ArrowLeft", "ArrowDown"]) expect(actionFor(press(code, { shiftKey: true }), km)).toBeNull();
  });

  it("leaves them to their own feature, not the drawing controller", () => {
    expect(isDrawingAction("indicators")).toBe(false);
    expect(isDrawingAction("rewindStep")).toBe(false);
    expect(isDrawingAction("trend")).toBe(true);
    expect(isDrawingAction("snap")).toBe(true);
  });

  it("can be rebound and listed in the sheet", () => {
    const next = resolveKeymap(rebind({}, "rewindPlay", { code: "KeyJ" }).keymap);
    expect(actionFor(press("KeyJ"), next)).toBe("rewindPlay");
    expect(actionFor(press("KeyK"), next)).toBeNull();
    const chart = shortcutSections(next).find((s) => s.title === "Chart");
    expect(chart?.rows.find((r) => r.action === "rewindPlay")?.keys).toBe("J");
  });
});

describe("keyboard shortcuts sheet", () => {
  const sections = shortcutSections();
  const rows = sections.flatMap((s) => s.rows);

  it("lists the alert shortcut with the crosshair price", () => {
    const alerts = sections.find((s) => s.title === "Alerts");
    const row = alerts?.rows.find((r) => r.keys === shortcutLabel(ALERT_KEY));
    expect(row?.label).toMatch(/crosshair/i);
    expect(alerts?.rows.some((r) => /right-click/i.test(r.keys))).toBe(true);
  });

  it("lists every rebindable key from the live keymap", () => {
    const km = resolveKeymap(rebind({}, "trend", { code: "KeyQ" }).keymap);
    const trend = shortcutSections(km)
      .flatMap((s) => s.rows)
      .find((r) => r.action === "trend");
    expect(trend?.keys).toBe("Q");
  });

  it("has no key listed for two actions and lists its own key", () => {
    const keys = rows.map((r) => r.keys).filter((k) => k && !/click|hold|Arrows/.test(k));
    expect(new Set(keys).size).toBe(keys.length);
    expect(rows.some((r) => r.keys === SHORTCUTS_KEY)).toBe(true);
  });
});
