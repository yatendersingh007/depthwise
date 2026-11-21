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

const { PREFS_KEY, toggleFavorite } = await import("./store");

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
