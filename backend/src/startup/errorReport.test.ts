import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportError, resetErrorReportThrottle } from "./errorReport.js";

describe("error webhook", () => {
  const fetchMock = vi.fn(async () => new Response("ok"));
  beforeEach(() => {
    fetchMock.mockClear();
    resetErrorReportThrottle();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ERROR_WEBHOOK_URL;
  });

  it("does nothing when ERROR_WEBHOOK_URL is empty", async () => {
    await reportError("crash", { message: "boom" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts one JSON body, throttled per kind", async () => {
    process.env.ERROR_WEBHOOK_URL = "https://hooks.example.com/x";
    await reportError("dhan_login_failed", { message: "bad pin" });
    await reportError("dhan_login_failed", { message: "bad pin" });
    await reportError("crash", { message: "boom" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hooks.example.com/x");
    expect(JSON.parse(String(init.body))).toMatchObject({ service: "depthwise-api", kind: "dhan_login_failed", message: "bad pin" });
  });

  it("force skips the throttle and a failing webhook never throws", async () => {
    process.env.ERROR_WEBHOOK_URL = "https://hooks.example.com/x";
    fetchMock.mockRejectedValueOnce(new Error("down"));
    await expect(reportError("crash", {}, true)).resolves.toBeUndefined();
    await reportError("crash", {}, true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
