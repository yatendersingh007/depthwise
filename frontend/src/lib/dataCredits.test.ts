import { describe, expect, it, vi } from "vitest";
import { createCreditStore } from "./dataCredits";

describe("data credits on screen (data-lic-1b)", () => {
  it("lists each source once while any panel of it is mounted", () => {
    const store = createCreditStore();
    const fn = vi.fn();
    store.subscribe(fn);
    const a = store.add({ id: "gdelt", text: "News index: GDELT Project", url: "https://www.gdeltproject.org/" });
    const b = store.add({ id: "gdelt", text: "News index: GDELT Project", url: "https://www.gdeltproject.org/" });
    const c = store.add({ id: "cmc", text: "Crypto market data: CoinMarketCap", url: "https://coinmarketcap.com/" });
    expect(store.list().map((x) => x.id)).toEqual(["cmc", "gdelt"]);
    const before = store.list();
    a();
    a(); // idempotent
    expect(store.list()).toBe(before); // still one gdelt panel mounted: no change
    b();
    expect(store.list().map((x) => x.id)).toEqual(["cmc"]);
    c();
    expect(store.list()).toEqual([]);
    expect(fn).toHaveBeenCalledTimes(4);
  });
});
