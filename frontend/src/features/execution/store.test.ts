import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ fetchStatus: vi.fn() }));

const api = await import("./api");
const store = await import("./store");
const fetchStatus = vi.mocked(api.fetchStatus);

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
