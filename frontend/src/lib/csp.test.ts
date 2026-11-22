import { describe, expect, it } from "vitest";
import { originOf, pagePolicy, parsePolicy, PAYMENT_ORIGINS, WIDGET_ORIGINS, workerPolicy } from "./csp";
import { WIDGET_SCRIPT_BASE } from "@/features/markets-data/widgets";
import { PADDLE_JS, RAZORPAY_CHECKOUT_JS } from "@/features/account-ui/checkout";

const prod = parsePolicy(pagePolicy({ isDev: false, apiUrl: "https://api.example.com", wsUrl: "wss://api.example.com/ws" }));
const external = (sources: string[]) => sources.filter((s) => /^https?:|^wss?:/.test(s));

describe("page CSP", () => {
  it("allows exactly the widget loader and the two checkout scripts as third-party scripts", () => {
    // A path source for the widgets: only the embed loaders, not the whole shared bucket.
    expect(external(prod["script-src"])).toEqual([
      "https://s3.tradingview.com/external-embedding/",
      "https://checkout.razorpay.com",
      "https://cdn.paddle.com",
    ]);
    expect(prod["script-src"]).not.toContain("'unsafe-eval'");
    expect(WIDGET_SCRIPT_BASE.startsWith(WIDGET_ORIGINS.script[0])).toBe(true);
  });

  it("allows the checkout scripts the app actually loads", () => {
    expect(prod["script-src"]).toContain(originOf(RAZORPAY_CHECKOUT_JS));
    expect(prod["script-src"]).toContain(originOf(PADDLE_JS));
    expect(RAZORPAY_CHECKOUT_JS).toBe("https://checkout.razorpay.com/v1/checkout.js");
    expect(PADDLE_JS).toBe("https://cdn.paddle.com/paddle/v2/paddle.js");
  });

  it("allows exactly the widget and checkout frames and nothing else to be framed", () => {
    expect(prod["frame-src"]).toEqual([
      "https://s.tradingview.com",
      "https://www.tradingview-widget.com",
      "https://api.razorpay.com",
      "https://buy.paddle.com",
      "https://sandbox-buy.paddle.com",
    ]);
    expect(prod["frame-ancestors"]).toEqual(["'none'"]);
  });

  it("keeps every other directive to our own origin, the API and Razorpay's checkout API", () => {
    expect(external(prod["connect-src"])).toEqual(["https://api.example.com", "wss://api.example.com", "https://api.razorpay.com"]);
    expect(external(prod["img-src"])).toEqual([]);
    expect(external(prod["style-src"])).toEqual([]);
    expect(external(prod["font-src"])).toEqual([]);
    expect(external(prod["form-action"])).toEqual(["https://api.example.com"]);
    expect(prod["default-src"]).toEqual(["'self'"]);
    expect(prod["object-src"]).toEqual(["'none'"]);
    // No wildcard anywhere.
    expect(Object.values(prod).flat().some((s) => s.includes("*"))).toBe(false);
  });

  it("lists payment origins over HTTPS only, host by host", () => {
    for (const src of [...PAYMENT_ORIGINS.script, ...PAYMENT_ORIGINS.frame, ...PAYMENT_ORIGINS.connect]) {
      expect(src).toMatch(/^https:\/\/[a-z0-9.-]+$/);
      expect(originOf(src)).toBe(src);
    }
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
