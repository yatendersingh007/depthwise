import { describe, expect, it, vi } from "vitest";
import { callAll, parseFrame } from "./socketDispatch";

describe("parseFrame", () => {
  it.each([
    ["bad JSON", "{bad"],
    ["undefined", undefined],
    ["binary", new ArrayBuffer(1)],
    ["null", "null"],
    ["a number", "42"],
    ["a string", '"x"'],
    ["an array", "[]"],
  ])("returns null for %s", (_name, data) => {
    expect(parseFrame(data)).toBeNull();
  });

  it("returns a plain object", () => {
    expect(parseFrame('{"type":"ticker"}')).toEqual({ type: "ticker" });
  });
});

describe("callAll", () => {
  it("keeps calling the rest when one listener throws, and logs it once", () => {
    const log = vi.fn();
    const spy = vi.fn();
    const boom = () => {
      throw new Error("boom");
    };
    expect(() => callAll([boom, spy], { n: 1 }, log)).not.toThrow();
    expect(spy).toHaveBeenCalledWith({ n: 1 });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("accepts a Set and passes the argument through", () => {
    const a = vi.fn();
    const b = vi.fn();
    callAll(new Set([a, b]), "code", vi.fn());
    expect(a).toHaveBeenCalledWith("code");
    expect(b).toHaveBeenCalledWith("code");
  });
});
