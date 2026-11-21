import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _resetUnseenCache, clearUnseen, getUnseen, noteFirings, unseenLabel } from "./unseen";

const KEY = "tradeview:alerts.unseen";

/** Minimal localStorage for the Node test environment. */
function installStorage() {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
  return data;
}

describe("unseen alert firings (sidebar and History badge)", () => {
  let data: Map<string, string>;
  beforeEach(() => {
    data = installStorage();
    _resetUnseenCache();
  });
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    _resetUnseenCache();
  });

  it("counts firings and clears when History is viewed", () => {
    expect(getUnseen()).toBe(0);
    noteFirings(1);
    noteFirings(2);
    expect(getUnseen()).toBe(3);
    clearUnseen();
    expect(getUnseen()).toBe(0);
  });

  it("ignores non-positive counts", () => {
    noteFirings(0);
    noteFirings(-4);
    expect(getUnseen()).toBe(0);
  });

  it("survives a reload through storage", () => {
    noteFirings(4);
    expect(data.get(KEY)).toBe("4");
    _resetUnseenCache();
    expect(getUnseen()).toBe(4);
  });

  it("treats a corrupt stored value as zero", () => {
    data.set(KEY, JSON.stringify("lots"));
    expect(getUnseen()).toBe(0);
    data.set(KEY, "-3");
    _resetUnseenCache();
    expect(getUnseen()).toBe(0);
  });

  it("caps the count and labels the cap", () => {
    noteFirings(5000);
    expect(getUnseen()).toBe(999);
    expect(unseenLabel(getUnseen())).toBe("999+");
    expect(unseenLabel(7)).toBe("7");
  });
});
