import { afterEach, describe, expect, it, vi } from "vitest";

const DEFAULTS = { fundingPane: false, oiPane: false, liqScope: "all", liqMin: 0 };

async function load(stored?: string) {
  vi.resetModules();
  const map = new Map<string, string>();
  if (stored !== undefined) map.set("tradeview:markets", stored);
  vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
  vi.stubGlobal("window", new EventTarget());
  vi.doMock("@/lib/cloudSync", () => ({ onRemoteStateApplied: () => () => {} }));
  return await import("./settings");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/cloudSync");
});

describe("parseMarketsSettings", () => {
  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 7],
    ["wrong-typed fields", { fundingPane: "yes", oiPane: 1, liqScope: 3, liqMin: "5" }],
    ["a negative minimum", { liqMin: -1 }],
  ])("falls back to the defaults for %s", async (_name, raw) => {
    const { parseMarketsSettings } = await load();
    expect(parseMarketsSettings(raw)).toEqual(DEFAULTS);
  });

  it("takes valid fields", async () => {
    const { parseMarketsSettings } = await load();
    expect(parseMarketsSettings({ fundingPane: true, oiPane: true, liqScope: "pair", liqMin: 5 })).toEqual({
      fundingPane: true,
      oiPane: true,
      liqScope: "pair",
      liqMin: 5,
    });
  });
});

describe("getMarketsSettings", () => {
  it.each(["null", "7", '"x"', "[]"])("returns the defaults when the stored value is %s", async (raw) => {
    const { getMarketsSettings } = await load(raw);
    expect(getMarketsSettings()).toEqual(DEFAULTS);
  });
});
