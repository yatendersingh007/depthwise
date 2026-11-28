import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ fetchStatus: vi.fn(), fetchRules: vi.fn(), fetchAccount: vi.fn(), fetchOpenOrders: vi.fn() }));

const api = await import("./api");
const store = await import("./store");
const { ApiError } = await import("@/lib/api");
const fetchStatus = vi.mocked(api.fetchStatus);
const fetchRules = vi.mocked(api.fetchRules);

describe("execution status loading", () => {
  beforeEach(() => fetchStatus.mockReset());

  it("does not ask the API while the session is loading or anonymous", async () => {
    await store.refreshStatus();
    expect(fetchStatus).not.toHaveBeenCalled();
    store.setExecSession("anonymous");
    await store.refreshStatus();
    expect(fetchStatus).not.toHaveBeenCalled();
    expect(store.getExecState().phase).toBe("signed-out");
  });

  it("shares one request between concurrent refreshes once signed in", async () => {
    fetchStatus.mockResolvedValue({ mode: "testnet", keys: [] } as unknown as Awaited<ReturnType<typeof api.fetchStatus>>);
    store.setExecSession("authenticated");
    await Promise.all([store.refreshStatus(), store.refreshStatus()]);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(store.getExecState().phase).toBe("ready");
  });
});

describe("loadRules", () => {
  beforeEach(async () => {
    fetchStatus.mockReset();
    fetchRules.mockReset();
    vi.mocked(api.fetchAccount).mockReset().mockResolvedValue({ balances: [] } as unknown as Awaited<ReturnType<typeof api.fetchAccount>>);
    vi.mocked(api.fetchOpenOrders).mockReset().mockResolvedValue([] as unknown as Awaited<ReturnType<typeof api.fetchOpenOrders>>);
    fetchStatus.mockResolvedValue({ mode: "testnet", keys: [{ environment: "testnet" }] } as unknown as Awaited<ReturnType<typeof api.fetchStatus>>);
    store.setExecSession("authenticated");
    await store.refreshStatus();
  });

  it("keeps why the fetch failed per symbol, and clears it once the fetch works", async () => {
    fetchRules.mockRejectedValueOnce(new ApiError(502, "Binance is unavailable"));
    await expect(store.loadRules("BTCUSDT")).resolves.toBeNull();
    expect(store.getExecState().rulesError["BTCUSDT"]).toBe("Binance is unavailable");

    const rules = { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT" } as unknown as Awaited<ReturnType<typeof api.fetchRules>>;
    fetchRules.mockResolvedValueOnce(rules);
    await expect(store.loadRules("BTCUSDT")).resolves.toBe(rules);
    expect(store.getExecState().rulesError["BTCUSDT"]).toBeUndefined();
    expect(store.getExecState().rules["BTCUSDT"]).toBe(rules);
  });

  it("never asks for the rules of a symbol that is not a Binance spot pair", async () => {
    await expect(store.loadRules("BTCUSDT.P")).resolves.toBeNull();
    await expect(store.loadRules("DHAN:NIFTY")).resolves.toBeNull();
    expect(fetchRules).not.toHaveBeenCalled();
  });
});
