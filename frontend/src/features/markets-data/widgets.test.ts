import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isWidgetOnly, WIDGET_ONLY_NOTE } from "@/lib/markets";
import { newAccount, placeOrder } from "@/lib/paper";
import {
  GLOBAL_SYMBOLS,
  INDIA_SYMBOLS,
  initialView,
  marketOf,
  scriptUrl,
  searchWidgetSymbols,
  WIDGET_CAPTION,
  WIDGET_SCRIPT_BASE,
  WIDGET_SYMBOLS,
  widgetConfig,
  widgetSymbol,
} from "./widgets";

describe("widget catalogue", () => {
  it("is widget-only end to end: never a chart, paper-trading or alert symbol", () => {
    for (const s of WIDGET_SYMBOLS) {
      expect(isWidgetOnly(s.id), s.id).toBe(true);
      const r = placeOrder(newAccount(10_000, 0), { symbol: s.id, side: "buy", type: "market", qty: 1 }, 100, 1);
      expect(r.error, s.id).toBe(WIDGET_ONLY_NOTE);
    }
  });

  it("covers the Indian index complex first, and funds rather than US index values", () => {
    expect(INDIA_SYMBOLS[0].id).toBe("BSE:SENSEX");
    expect(GLOBAL_SYMBOLS.some((s) => /SPX|NDX|DJI\b|^TVC:/.test(s.id))).toBe(false);
    expect(GLOBAL_SYMBOLS.filter((s) => s.kind === "etf").map((s) => s.id)).toEqual(["AMEX:SPY", "NASDAQ:QQQ", "AMEX:DIA", "AMEX:IWM"]);
    expect(new Set(WIDGET_SYMBOLS.map((s) => s.id)).size).toBe(WIDGET_SYMBOLS.length);
  });

  it("never lists NSE ids: the free widgets show them as an invalid symbol", () => {
    expect(INDIA_SYMBOLS.map((s) => s.id)).toEqual([
      "BSE:SENSEX",
      "BSE:HDFCBANK",
      "BSE:ICICIBANK",
      "BSE:RELIANCE",
      "BSE:SBIN",
      "BSE:INFY",
      "BSE:TCS",
      "BSE:AXISBANK",
    ]);
    expect(WIDGET_SYMBOLS.some((s) => s.id.startsWith("NSE:") || /NIFTY/.test(s.id))).toBe(false);
    const tape = widgetConfig("ticker-tape", "dark", { market: "india" }) as { symbols: { proName: string }[] };
    expect(tape.symbols.every((s) => s.proName.startsWith("BSE:"))).toBe(true);
    expect(widgetConfig("advanced-chart", "dark")).toMatchObject({ symbol: "BSE:SENSEX" });
  });

  it("opens an NSE link on the company's BSE listing, and an NSE-only index on the default", () => {
    expect(widgetSymbol("NSE:RELIANCE")).toMatchObject({ id: "BSE:RELIANCE", name: "Reliance Industries" });
    expect(widgetSymbol("NSE:TATAMOTORS")).toMatchObject({ id: "BSE:TATAMOTORS", market: "india" });
    expect(widgetSymbol("NSE:NIFTY")).toBeNull();
    expect(initialView({ symbol: "NSE:HDFCBANK" })).toEqual({ market: "india", symbol: "BSE:HDFCBANK" });
    expect(initialView({ symbol: "NSE:BANKNIFTY" })).toEqual({ market: "india", symbol: "BSE:SENSEX" });
  });

  it("links US companies (only) to their SEC ticker", () => {
    expect(widgetSymbol("NASDAQ:AAPL")?.secTicker).toBe("AAPL");
    expect(WIDGET_SYMBOLS.filter((s) => s.secTicker).every((s) => s.market === "global" && s.kind === "stock")).toBe(true);
  });

  it("resolves unknown widget-only ids by exchange and refuses our own symbols", () => {
    expect(widgetSymbol("BSE:TATAMOTORS")).toMatchObject({ market: "india", name: "TATAMOTORS" });
    expect(widgetSymbol("NYSE:JPM")).toMatchObject({ market: "global" });
    expect(widgetSymbol("BTCUSDT")).toBeNull();
    expect(marketOf("BSE:SENSEX")).toBe("india");
  });
});

describe("search", () => {
  it("matches tickers first, then names", () => {
    expect(searchWidgetSymbols("sensex").map((s) => s.id)).toEqual(["BSE:SENSEX"]);
    expect(searchWidgetSymbols("RELIANCE")[0].id).toBe("BSE:RELIANCE");
    expect(searchWidgetSymbols("apple")[0].id).toBe("NASDAQ:AAPL");
    expect(searchWidgetSymbols("bank").map((s) => s.id)).toContain("BSE:HDFCBANK");
    expect(searchWidgetSymbols("b")).toEqual([]);
    expect(searchWidgetSymbols("zzzz")).toEqual([]);
  });
});

describe("widget configuration", () => {
  it("loads the vendor's scripts from the allowed path", () => {
    expect(scriptUrl("advanced-chart")).toBe(`${WIDGET_SCRIPT_BASE}embed-widget-advanced-chart.js`);
    expect(scriptUrl("events")).toBe("https://s3.tradingview.com/external-embedding/embed-widget-events.js");
  });

  it("builds documented configs only: theme, symbols, locale", () => {
    const chart = widgetConfig("advanced-chart", "dark", { symbol: "BSE:RELIANCE" });
    expect(chart).toMatchObject({ symbol: "BSE:RELIANCE", theme: "dark", timezone: "Asia/Kolkata", allow_symbol_change: false, autosize: true });
    expect(widgetConfig("advanced-chart", "light", { symbol: "NASDAQ:AAPL" })).toMatchObject({ timezone: "Etc/UTC", theme: "light" });
    const tape = widgetConfig("ticker-tape", "light", { market: "global" }) as { symbols: { proName: string }[]; colorTheme: string };
    expect(tape.colorTheme).toBe("light");
    expect(tape.symbols.map((s) => s.proName)).toEqual(GLOBAL_SYMBOLS.map((s) => s.id));
    const overview = widgetConfig("market-overview", "dark", { market: "global" }) as { tabs: { title: string }[] };
    expect(overview.tabs.map((t) => t.title)).toEqual(["Funds", "Stocks", "Indices"]);
    // Nothing that would restyle or hide the vendor's branding.
    for (const kind of ["advanced-chart", "ticker-tape", "market-overview", "events"] as const) {
      const keys = Object.keys(widgetConfig(kind, "dark"));
      expect(keys.some((k) => /css|style_url|hide_logo|branding|custom_css_url/i.test(k)), kind).toBe(false);
    }
  });

  it("captions every widget as delayed data by the vendor", () => {
    expect(WIDGET_CAPTION).toBe("Delayed · Data by TradingView");
  });

  it("opens on the requested market or the symbol's own", () => {
    expect(initialView(undefined)).toEqual({ market: "india", symbol: "BSE:SENSEX" });
    expect(initialView({ market: "calendar" }).market).toBe("calendar");
    expect(initialView({ symbol: "NASDAQ:TSLA" })).toEqual({ market: "global", symbol: "NASDAQ:TSLA" });
    expect(initialView({ market: "india", symbol: "NASDAQ:TSLA" })).toEqual({ market: "india", symbol: "BSE:SENSEX" });
  });
});

describe("data-lic-1c: no CSS reaches into the vendor's widget", () => {
  it("no stylesheet in the app targets TradingView's widget classes", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.css$/.test(name) && /tradingview-widget|tv-embed|\[class\*=["']?tradingview/i.test(readFileSync(p, "utf8"))) offenders.push(p);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
