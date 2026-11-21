import type { IncomingMessage } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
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
});
