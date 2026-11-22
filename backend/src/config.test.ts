import { describe, expect, it } from "vitest";
import { visionMirrorWarning } from "./config.js";

describe("Binance Vision mirrors in production", () => {
  const mirrors = ["https://data-api.binance.vision", "wss://data-stream.binance.vision/stream"];

  it("warns when production reads the mirrors (their terms exclude commercial use)", () => {
    expect(visionMirrorWarning(true, mirrors)).toMatch(/development and CI only/);
    expect(visionMirrorWarning(true, ["https://api.binance.com", mirrors[1]])).toContain("data-stream.binance.vision");
  });

  it("stays quiet in development and for binance.com", () => {
    expect(visionMirrorWarning(false, mirrors)).toBeNull();
    expect(visionMirrorWarning(true, ["https://api.binance.com", "wss://stream.binance.com:9443/stream"])).toBeNull();
    expect(visionMirrorWarning(true, ["https://notbinance.vision.example.com", "not a url"])).toBeNull();
  });
});
