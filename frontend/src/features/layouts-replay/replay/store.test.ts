import { afterEach, describe, expect, it, vi } from "vitest";

async function load(stored?: string) {
  vi.resetModules();
  const map = new Map<string, string>();
  if (stored !== undefined) map.set("tradeview:replay", stored);
  vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
  vi.stubGlobal("window", new EventTarget());
  vi.doMock("@/lib/cloudSync", () => ({ onRemoteStateApplied: () => () => {} }));
  return await import("./store");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/cloudSync");
});

const DEFAULTS = { speed: 1, blind: false, results: [] };

describe("parseReplayPrefs", () => {
  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 7],
    ["wrong-typed fields", { speed: "fast", blind: "yes", results: "none" }],
  ])("falls back to the defaults for %s", async (_name, raw) => {
    const { parseReplayPrefs } = await load();
    expect(parseReplayPrefs(raw)).toEqual(DEFAULTS);
  });

  it("drops null and malformed results", async () => {
    const { parseReplayPrefs } = await load();
    const ok = { id: "r1", stats: { trades: 1 } };
    const out = parseReplayPrefs({ speed: 5, blind: true, results: [ok, null, 3, "x", { id: 5, stats: {} }, { id: "r2" }] });
    expect(out.speed).toBe(5);
    expect(out.blind).toBe(true);
    expect(out.results).toEqual([ok]);
  });
});

describe("getPrefs", () => {
  it.each(["null", "7", '"x"', "[]"])("returns the defaults when the stored value is %s", async (raw) => {
    const { getPrefs } = await load(raw);
    expect(getPrefs()).toEqual(DEFAULTS);
  });
});
