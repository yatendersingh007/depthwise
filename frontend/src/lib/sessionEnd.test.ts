import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, ApiError } from "./api";
import { isSessionEndedResponse, onSessionEnded } from "./sessionEnd";

const respond = (status: number, body: unknown) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

afterEach(() => vi.restoreAllMocks());

describe("session ended on the server", () => {
  it("is the sign-in gate's 401, not a wrong password", () => {
    expect(isSessionEndedResponse(401, { error: "Sign in required", code: "auth_required" })).toBe(true);
    expect(isSessionEndedResponse(401, { error: "Sign in required" })).toBe(true); // older servers
    expect(isSessionEndedResponse(401, { error: "Invalid email or password" })).toBe(false);
    expect(isSessionEndedResponse(401, { error: "Current password is incorrect" })).toBe(false);
    expect(isSessionEndedResponse(403, { code: "auth_required" })).toBe(false);
    expect(isSessionEndedResponse(401, "Sign in required")).toBe(false);
  });

  it("is reported by any API call that gets it (e.g. the alerts poll)", async () => {
    const seen = vi.fn();
    const off = onSessionEnded(seen);
    respond(401, { error: "Sign in required", code: "auth_required" });
    await expect(apiRequest("/api/alerts/events/since?after=0")).rejects.toBeInstanceOf(ApiError);
    expect(seen).toHaveBeenCalledTimes(1);

    respond(401, { error: "Invalid email or password" });
    await expect(apiRequest("/api/auth/login", { method: "POST", json: {} })).rejects.toBeInstanceOf(ApiError);
    expect(seen).toHaveBeenCalledTimes(1);

    off();
    respond(401, { error: "Sign in required", code: "auth_required" });
    await expect(apiRequest("/api/state")).rejects.toBeInstanceOf(ApiError);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
