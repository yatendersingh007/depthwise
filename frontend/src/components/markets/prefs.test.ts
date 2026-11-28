import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OLD = "tradeview:markets";
const NEW = "tradeview:markets-list";

let map: Map<string, string>;

async function load() {
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
  });
  vi.stubGlobal("window", new EventTarget());
  vi.doMock("@/lib/cloudSync", () => ({ onRemoteStateApplied: () => () => {} }));
  const prefs = await import("./prefs");
  const settings = await import("@/features/markets/settings");
  return { ...prefs, ...settings };
}

beforeEach(() => {
  map = new Map();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/cloudSync");
});

describe("markets list prefs", () => {
  it("migrates cat and chip from the old shared key without touching it", async () => {
    const legacy = JSON.stringify({ cat: "crypto", chip: "gainers", fundingPane: true, liqMin: 5 });
    map.set(OLD, legacy);
    const { readMarketsListPrefs } = await load();
    const p = readMarketsListPrefs();
    expect(p.cat).toBe("crypto");
    expect(p.chip).toBe("gainers");
    expect(map.get(OLD)).toBe(legacy);
    const written = JSON.parse(map.get(NEW)!);
    expect(written.cat).toBe("crypto");
    expect(written.chip).toBe("gainers");
    expect(written).not.toHaveProperty("fundingPane");
    expect(written).not.toHaveProperty("liqMin");
  });

  it("keeps the two keys apart when each side saves", async () => {
    map.set(OLD, JSON.stringify({ cat: "crypto", chip: "gainers", fundingPane: true, liqMin: 5 }));
    const { readMarketsListPrefs, writeMarketsListPrefs, setMarketsSettings } = await load();
    writeMarketsListPrefs({ ...readMarketsListPrefs(), chip: "losers" });
    setMarketsSettings({ oiPane: true });
    const old = JSON.parse(map.get(OLD)!);
    expect(old).toMatchObject({ fundingPane: true, oiPane: true, liqMin: 5 });
    const fresh = JSON.parse(map.get(NEW)!);
    expect(fresh.chip).toBe("losers");
    expect(fresh).not.toHaveProperty("fundingPane");
    expect(fresh).not.toHaveProperty("liqMin");
  });

  it("prefers the new key once it exists", async () => {
    map.set(OLD, JSON.stringify({ cat: "crypto" }));
    map.set(NEW, JSON.stringify({ cat: "us", chip: "losers" }));
    const { readMarketsListPrefs } = await load();
    expect(readMarketsListPrefs()).toMatchObject({ cat: "us", chip: "losers" });
  });

  it("treats a stored null as absent and returns the defaults when both keys are empty", async () => {
    map.set(NEW, "null");
    const { readMarketsListPrefs, DEFAULT_PREFS } = await load();
    expect(readMarketsListPrefs()).toEqual(DEFAULT_PREFS);
    expect(map.get(NEW)).toBe("null");
  });

  it("keeps only string variants for real categories", async () => {
    const { parseMarketsListPrefs } = await load();
    expect(parseMarketsListPrefs({ variants: { crypto: 5, bogus: "x", us: "perp" } }).variants).toEqual({ us: "perp" });
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 7],
    ["wrong-typed fields", { cat: 3, variants: "x", sort: { key: "name", dir: 1 }, chip: [] }],
  ])("falls back to the defaults for %s", async (_name, raw) => {
    const { parseMarketsListPrefs, DEFAULT_PREFS } = await load();
    expect(parseMarketsListPrefs(raw)).toEqual(DEFAULT_PREFS);
  });

  it("accepts a valid sort", async () => {
    const { parseMarketsListPrefs } = await load();
    expect(parseMarketsListPrefs({ sort: { key: "price", dir: "desc" } }).sort).toEqual({ key: "price", dir: "desc" });
  });
});
