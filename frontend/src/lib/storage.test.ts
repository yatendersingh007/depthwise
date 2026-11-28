import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function memoryStorage(failWrites = false) {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (failWrites) throw new Error("QuotaExceededError");
      map.set(k, String(v));
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

async function load(failWrites = false) {
  vi.resetModules();
  vi.stubGlobal("localStorage", memoryStorage(failWrites));
  return await import("./storage");
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("saveJson", () => {
  it("returns true on success and still notifies onSave listeners", async () => {
    const s = await load();
    const saved = vi.fn();
    s.onSave(saved);
    expect(s.saveJson("tradeview:a", { x: 1 })).toBe(true);
    expect(saved).toHaveBeenCalledWith("tradeview:a");
    expect(s.loadJson("tradeview:a", null)).toEqual({ x: 1 });
  });

  it("returns false when the write throws, skips onSave and fires the failure listener once", async () => {
    const s = await load(true);
    const saved = vi.fn();
    const failed = vi.fn();
    s.onSave(saved);
    s.onSaveFailed(failed);
    expect(s.saveJson("tradeview:a", 1)).toBe(false);
    expect(saved).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("returns false when the value cannot be serialised", async () => {
    const s = await load();
    const failed = vi.fn();
    s.onSaveFailed(failed);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(s.saveJson("tradeview:a", cyclic)).toBe(false);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("throttles the failure signal: not again within the window, again after it", async () => {
    vi.setSystemTime(1_000);
    const s = await load(true);
    const failed = vi.fn();
    s.onSaveFailed(failed);
    s.saveJson("k", 1);
    vi.setSystemTime(1_000 + 30_000);
    s.saveJson("k", 2);
    expect(failed).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1_000 + s.SAVE_FAILED_THROTTLE_MS + 1_000);
    s.saveJson("k", 3);
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it("fires on the first failure even when the clock is near zero", async () => {
    vi.setSystemTime(0);
    const s = await load(true);
    const failed = vi.fn();
    s.onSaveFailed(failed);
    s.saveJson("k", 1);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("does not use up the window when nobody is listening", async () => {
    vi.setSystemTime(5_000);
    const s = await load(true);
    expect(s.saveJson("k", 1)).toBe(false);
    const failed = vi.fn();
    s.onSaveFailed(failed);
    vi.setSystemTime(6_000);
    s.saveJson("k", 2);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("stops calling a listener once it unsubscribes", async () => {
    const s = await load(true);
    const failed = vi.fn();
    const off = s.onSaveFailed(failed);
    off();
    s.saveJson("k", 1);
    expect(failed).not.toHaveBeenCalled();
  });
});

describe("loadJson", () => {
  it("keeps the two-argument form unchanged", async () => {
    const s = await load();
    localStorage.setItem("k", "null");
    expect(s.loadJson("k", { a: 1 })).toBeNull();
    expect(s.loadJson("missing", 5)).toBe(5);
    localStorage.setItem("bad", "{oops");
    expect(s.loadJson("bad", 9)).toBe(9);
  });

  it("returns the fallback when the validator rejects the stored value", async () => {
    const s = await load();
    for (const raw of ["null", "[]", '"x"', "7"]) {
      localStorage.setItem("k", raw);
      expect(s.loadJson<unknown>("k", { fallback: true }, s.isObject)).toEqual({ fallback: true });
    }
    localStorage.setItem("k", '{"a":1}');
    expect(s.loadJson<unknown>("k", null, s.isObject)).toEqual({ a: 1 });
  });

  it("isObject and isArray tell the shapes apart", async () => {
    const s = await load();
    expect([null, [], "x", 7, undefined].map(s.isObject)).toEqual([false, false, false, false, false]);
    expect(s.isObject({})).toBe(true);
    expect(s.isArray([])).toBe(true);
    expect(s.isArray({})).toBe(false);
  });
});
