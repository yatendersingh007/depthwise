import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logUpstreamFailure, resetUpstreamLog, sendUpstreamError, UPSTREAM_LOG_WINDOW_MS } from "./errors.js";
import { requestContext } from "../http/requestLog.js";
import { UpstreamError } from "./http.js";

afterEach(() => {
  resetUpstreamLog();
  vi.restoreAllMocks();
});

describe("logging upstream failures", () => {
  it("writes one line per failure per window, with how many were left out, and no stack", () => {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const err = new UpstreamError("GDELT Project", 504, "GDELT Project timed out");
    expect(logUpstreamFailure(err, 0, log)).toBe(true);
    for (let i = 1; i <= 5; i++) expect(logUpstreamFailure(err, i * 1000, log)).toBe(false);
    expect(lines).toEqual(["[upstream] GDELT Project: GDELT Project timed out (HTTP 504)"]);
    expect(logUpstreamFailure(err, UPSTREAM_LOG_WINDOW_MS + 1, log)).toBe(true);
    expect(lines[1]).toBe("[upstream] GDELT Project: GDELT Project timed out (HTTP 504); 5 more like it in the last minute");
    expect(lines.join("\n")).not.toMatch(/\n\s+at /);
  });

  it("keeps different failures apart", () => {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(logUpstreamFailure(new UpstreamError("Binance", 502, "Binance answered HTTP 500"), 0, log)).toBe(true);
    expect(logUpstreamFailure(new UpstreamError("GDELT Project", 504, "GDELT Project timed out"), 0, log)).toBe(true);
    expect(lines).toHaveLength(2);
  });
});

describe("sendUpstreamError", () => {
  const res = () => {
    const out = { code: 0, body: undefined as unknown };
    const r = { setHeader: () => r, status: (c: number) => ((out.code = c), r), json: (b: unknown) => ((out.body = b), r) } as unknown as Response;
    return { r, out };
  };

  it("answers an unreachable source with 502 and logs one line, not a stack trace", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { r, out } = res();
    for (let i = 0; i < 3; i++) sendUpstreamError(r, new UpstreamError("GDELT Project", 504, "GDELT Project timed out"));
    expect(out.code).toBe(502);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("still prints the full error for anything that is not an upstream failure (a bug)", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { r, out } = res();
    const bug = new TypeError("x is not a function");
    sendUpstreamError(r, bug);
    expect(out.code).toBe(502);
    expect(error).toHaveBeenCalledWith(bug);
  });

  it("hides the text of an unknown error from the client", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { r, out } = res();
    sendUpstreamError(r, new TypeError("secret detail /srv/x"));
    expect(out.code).toBe(502);
    expect(out.body).toEqual({ error: "Internal server error" });
    expect(JSON.stringify(out.body)).not.toContain("secret detail");
  });

  it("gives the request id with an unknown error, so a report can be matched to the log", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { r, out } = res();
    const req = { get: () => "abc-123" } as unknown as Request;
    requestContext({ log: false })(req, r as unknown as Response, () => {});
    Object.assign(r, { req });
    sendUpstreamError(r, new TypeError("secret detail"));
    expect(out.code).toBe(502);
    expect(out.body).toEqual({ error: "Internal server error", requestId: "abc-123" });
  });

  it("keeps the message of an upstream failure", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { r, out } = res();
    sendUpstreamError(r, new UpstreamError("V", 502, "V answered HTTP 500"));
    expect(out.code).toBe(502);
    expect(out.body).toEqual({ error: "V answered HTTP 500" });
  });
});
