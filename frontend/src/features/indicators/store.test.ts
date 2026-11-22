import { describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
let remote: ((keys: string[]) => void) | null = null;

vi.stubGlobal("window", {});
vi.mock("@/lib/storage", () => ({
  loadJson: (key: string, fallback: unknown) => (stored.has(key) ? stored.get(key) : fallback),
  saveJson: (key: string, value: unknown) => stored.set(key, JSON.parse(JSON.stringify(value))),
}));
vi.mock("@/lib/cloudSync", () => ({
  onRemoteStateApplied: (fn: (keys: string[]) => void) => {
    remote = fn;
    return () => (remote = null);
  },
}));

const { PREFS_KEY, MAX_RECENT, toggleFavorite, saveTemplate, renameTemplate, noteRecent, saveMyDefault, clearMyDefault, getIndicatorPrefs } = await import("./store");
const { createInstance } = await import("@/lib/indicatorModel");

describe("recent and my defaults", () => {
  it("keeps recently added types newest first, de-duplicated and capped", () => {
    stored.clear();
    remote?.([PREFS_KEY]);
    noteRecent(["rsi"]);
    noteRecent(["macd", "ema"]);
    noteRecent(["rsi", "not-a-type"]);
    expect(getIndicatorPrefs().recent).toEqual(["rsi", "ema", "macd"]);
    noteRecent(["sma", "bb", "vwap", "atr", "obv", "cvd"]);
    expect(getIndicatorPrefs().recent).toHaveLength(MAX_RECENT);
    expect(getIndicatorPrefs().recent?.[0]).toBe("cvd");
  });

  it("saves, reloads and forgets a per-type default", () => {
    stored.clear();
    remote?.([PREFS_KEY]);
    saveMyDefault({ ...createInstance("rsi"), params: { period: 9, source: "close" }, color: "#abcdef" });
    // Reload from storage (another tab or device) and read it back validated.
    remote?.([PREFS_KEY]);
    expect(getIndicatorPrefs().defaults?.rsi).toMatchObject({ params: { period: 9, source: "close" }, color: "#abcdef" });
    clearMyDefault("rsi");
    expect(getIndicatorPrefs().defaults).toBeUndefined();
    expect(stored.get(PREFS_KEY)).toEqual({ favorites: [], templates: [] });
  });
});

describe("template rename", () => {
  it("renames in place and refuses empty or duplicate names", () => {
    stored.clear();
    remote?.([PREFS_KEY]);
    const a = saveTemplate("Trend", []);
    saveTemplate("Momentum", []);
    expect(renameTemplate(a.id, "  Trend + RSI ")).toEqual({ ok: true });
    expect(renameTemplate(a.id, "")).toMatchObject({ ok: false });
    expect(renameTemplate(a.id, "momentum")).toMatchObject({ ok: false });
    expect(renameTemplate("missing", "X")).toMatchObject({ ok: false });
    const saved = stored.get(PREFS_KEY) as { templates: { id: string; name: string }[] };
    expect(saved.templates.find((t) => t.id === a.id)?.name).toBe("Trend + RSI");
    expect(saved.templates).toHaveLength(2);
    stored.clear();
    remote?.([PREFS_KEY]);
  });
});

describe("indicator prefs store", () => {
  it("re-reads synced prefs applied while nothing was subscribed, instead of saving the stale cache", () => {
    toggleFavorite("bb");
    expect(stored.get(PREFS_KEY)).toEqual({ favorites: ["bb"], templates: [] });

    // Another device's copy arrives while the picker is closed.
    stored.set(PREFS_KEY, { favorites: ["vwma"], templates: [{ id: "t1", name: "Remote", createdAt: 1, indicators: [] }] });
    remote?.([PREFS_KEY]);

    toggleFavorite("keltner");
    expect(stored.get(PREFS_KEY)).toEqual({
      favorites: ["vwma", "keltner"],
      templates: [{ id: "t1", name: "Remote", createdAt: 1, indicators: [] }],
    });
  });
});
