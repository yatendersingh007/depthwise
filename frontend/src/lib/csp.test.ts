import { describe, expect, it } from "vitest";
import { pagePolicy, parsePolicy, WIDGET_ORIGINS, workerPolicy } from "./csp";
import { WIDGET_SCRIPT_BASE } from "@/features/markets-data/widgets";

const prod = parsePolicy(pagePolicy({ isDev: false, apiUrl: "https://api.example.com", wsUrl: "wss://api.example.com/ws" }));
const external = (sources: string[]) => sources.filter((s) => /^https?:|^wss?:/.test(s));

describe("page CSP", () => {
  it("allows exactly TradingView's widget loader as the only third-party script", () => {
    // A path source: only the embed loaders, not the whole shared bucket.
    expect(external(prod["script-src"])).toEqual(["https://s3.tradingview.com/external-embedding/"]);
    expect(prod["script-src"]).not.toContain("'unsafe-eval'");
    expect(WIDGET_SCRIPT_BASE.startsWith(WIDGET_ORIGINS.script[0])).toBe(true);
  });

  it("allows exactly the widget frames and nothing else to be framed", () => {
    expect(prod["frame-src"]).toEqual(["https://s.tradingview.com", "https://www.tradingview-widget.com"]);
    expect(prod["frame-ancestors"]).toEqual(["'none'"]);
  });

  it("keeps every other directive to our own origin and API", () => {
    expect(external(prod["connect-src"])).toEqual(["https://api.example.com", "wss://api.example.com"]);
    expect(external(prod["img-src"])).toEqual([]);
    expect(external(prod["style-src"])).toEqual([]);
    expect(external(prod["font-src"])).toEqual([]);
    expect(prod["default-src"]).toEqual(["'self'"]);
    expect(prod["object-src"]).toEqual(["'none'"]);
    // No wildcard anywhere.
    expect(Object.values(prod).flat().some((s) => s.includes("*"))).toBe(false);
  });

  it("adds eval and ws: only in development", () => {
    const dev = parsePolicy(pagePolicy({ isDev: true, apiUrl: "http://localhost:4000", wsUrl: "ws://localhost:4000/ws" }));
    expect(dev["script-src"]).toContain("'unsafe-eval'");
    expect(dev["connect-src"]).toContain("ws:");
  });

  it("keeps the strategy worker off the network", () => {
    const w = parsePolicy(workerPolicy());
    expect(w["connect-src"]).toEqual(["'none'"]);
    expect(w["default-src"]).toEqual(["'none'"]);
  });
});
