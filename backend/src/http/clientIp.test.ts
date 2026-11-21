import type { IncomingMessage } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
import { parseTrustProxy } from "../config.js";
import { clientIpResolver } from "./clientIp.js";

const request = (remoteAddress: string, forwarded?: string) =>
  ({ headers: forwarded ? { "x-forwarded-for": forwarded } : {}, socket: { remoteAddress } }) as unknown as IncomingMessage;

describe("clientIpResolver", () => {
  it("uses the peer address unless trust proxy is set", () => {
    const ip = clientIpResolver(express());
    expect(ip(request("10.0.0.2", "1.2.3.4"))).toBe("10.0.0.2");
  });

  it("honours the app's trust proxy setting like req.ip", () => {
    const app = express();
    app.set("trust proxy", 1);
    expect(clientIpResolver(app)(request("10.0.0.2", "9.9.9.9, 1.2.3.4"))).toBe("1.2.3.4");
  });

  it("treats the documented TRUST_PROXY=1 as one hop, not as the address 0.0.0.1", () => {
    const app = express();
    app.set("trust proxy", parseTrustProxy("1"));
    expect(clientIpResolver(app)(request("10.0.0.2", "9.9.9.9, 1.2.3.4"))).toBe("1.2.3.4");
  });
});

describe("parseTrustProxy", () => {
  it("maps hop counts to numbers, booleans to booleans and keeps address lists", () => {
    expect(parseTrustProxy(undefined)).toBeUndefined();
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("loopback, 10.0.0.0/8")).toBe("loopback, 10.0.0.0/8");
  });
});
