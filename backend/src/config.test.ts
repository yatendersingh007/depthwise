import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_WS_MAX_TOPICS_PER_IP, WS_MAX_TOPICS_PER_IP, wsMaxTopicsPerIpFromEnv, blockDhanOwnerFeed, dhanOwnerCredentials, dhanOwnerFeedBlockedReason, unblockDhanOwnerFeed as unblockForTests, visionMirrorWarning } from "./config.js";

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

describe("Dhan owner login", () => {
  const keys = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    unblockForTests();
  });

  it("needs the whole DHAN_* set and nothing else (no extra opt-in flag)", () => {
    process.env.DHAN_CLIENT_ID = "1100000001";
    process.env.DHAN_PIN = "123456";
    delete process.env.DHAN_TOTP_SECRET;
    expect(dhanOwnerCredentials()).toBeNull();
    process.env.DHAN_TOTP_SECRET = "JBSWY3DPEHPK3PXP";
    expect(dhanOwnerCredentials()).toEqual({ clientId: "1100000001", pin: "123456", totpSecret: "JBSWY3DPEHPK3PXP" });
  });

  it("is switched off in this process when another one holds the login", () => {
    process.env.DHAN_CLIENT_ID = "1100000001";
    process.env.DHAN_PIN = "123456";
    process.env.DHAN_TOTP_SECRET = "JBSWY3DPEHPK3PXP";
    blockDhanOwnerFeed("process 99 already holds it");
    expect(dhanOwnerCredentials()).toBeNull();
    expect(dhanOwnerFeedBlockedReason()).toMatch(/99/);
  });
});

describe("WS_MAX_TOPICS_PER_IP", () => {
  it("defaults to 300 when unset, empty or invalid", () => {
    expect(DEFAULT_WS_MAX_TOPICS_PER_IP).toBe(300);
    expect(wsMaxTopicsPerIpFromEnv(undefined)).toBe(300);
    expect(wsMaxTopicsPerIpFromEnv("")).toBe(300);
    expect(wsMaxTopicsPerIpFromEnv("abc")).toBe(300);
    expect(wsMaxTopicsPerIpFromEnv("-5")).toBe(300);
    expect(wsMaxTopicsPerIpFromEnv("1.5")).toBe(300);
  });

  it("takes a positive integer override", () => {
    expect(wsMaxTopicsPerIpFromEnv("150")).toBe(150);
    expect(wsMaxTopicsPerIpFromEnv(" 1000 ")).toBe(1000);
  });

  it("treats 0 as no limit", () => {
    expect(wsMaxTopicsPerIpFromEnv("0")).toBeUndefined();
  });

  it("the exported setting is the default when the test environment does not set it", () => {
    if (!process.env.WS_MAX_TOPICS_PER_IP) expect(WS_MAX_TOPICS_PER_IP).toBe(300);
  });
});
