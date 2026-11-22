import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildAssumptions } from "@/lib/strategy/assumptions";
import { runEngine, type Trade } from "@/lib/strategy/engine";
import { runJob } from "@/lib/strategy/job";
import { computeMetrics } from "@/lib/strategy/metrics";
import { METRIC_INFO } from "@/lib/strategy/metricInfo";
import { SPEC_TEMPLATES } from "@/lib/strategy/templates";
import type { Candle } from "@/lib/types";
import { AssumptionsCard, StatsGrid, TradesTable } from "./Report";

const H = 3600;
const bar = (i: number, p: number): Candle => ({ time: 1_700_000_000 + i * H, open: p, high: p + 0.5, low: p - 0.5, close: p, volume: 1 });
const wave = (n: number) => Array.from({ length: n }, (_, i) => bar(i, 100 + 20 * Math.sin(i / 15) + i * 0.05));
const config = { capital: 10_000, commissionPct: 0.1, slippageBps: 0, slippageTicks: 0, fill: "nextOpen" as const };
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');

describe("Strategy Lab P2 report pieces", () => {
  const { metrics, result } = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [{ symbol: "X", candles: wave(1500), tickSize: 0.01 }], config, intervalSec: H });

  it("gives every scorecard tile an info tip (strategy-30) under Return / Risk / Trade quality / Costs", () => {
    const out = decode(html(createElement(StatsGrid, { m: metrics })));
    for (const group of ["Return", "Risk", "Trade quality", "Costs"]) expect(out).toContain(`<h3>${group}</h3>`);
    const labels = [...out.matchAll(/<dt><span>([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThan(15);
    for (const label of labels) {
      expect(out).toContain(`aria-label="About ${label}"`);
      expect(out).toContain((METRIC_INFO as Record<string, string>)[label]);
    }
    expect(out).toContain('role="tooltip"');
  });

  it("pairs signed values with arrows, not color alone (guard-color)", () => {
    const out = html(createElement(StatsGrid, { m: metrics, compact: true }));
    expect(out).toMatch(/lab-arrow/);
  });

  it("shows funding and liquidations when a run has them", () => {
    const candles: Candle[] = [bar(0, 100), bar(1, 100), { ...bar(2, 100), low: 40, close: 50 }, bar(3, 50)];
    const r = runEngine([{ symbol: "X", candles, tickSize: 0.01 }], { onBar: ({ index }) => (index === 0 ? { type: "entry", side: "long", sizing: { type: "percentEquity", value: 100 } } : null) }, {
      ...config,
      leverage: 10,
      funding: { ratePct: 0.01 },
    });
    const m = computeMetrics(r, H);
    expect(m.liquidations).toBe(1);
    const out = html(createElement(StatsGrid, { m }));
    expect(out).toContain("1 position liquidated");
    expect(out).toContain("Liquidations");
  });

  it("renders only a window of a long trade log (strategy-29)", () => {
    const base = result.trades[0];
    const many: Trade[] = Array.from({ length: 20_000 }, (_, i) => ({ ...base, entryTime: base.entryTime + i * 10, exitTime: base.entryTime + i * 10 + 5 }));
    const out = html(createElement(TradesTable, { trades: many, fileName: "x.csv", multi: false }));
    const rows = (out.match(/class="lab-row-btn num"/g) ?? []).length;
    expect(rows).toBeGreaterThan(5);
    expect(rows).toBeLessThan(60);
    expect(out).toContain('aria-rowcount="20001"');
    expect(out).toContain("20,000 closed");
    expect(out).toMatch(/class="lab-spacer" style="height:\d+px"/);
  });

  it("a read-only log has no selection buttons", () => {
    const out = html(createElement(TradesTable, { trades: result.trades, fileName: "x.csv", multi: false, readOnly: true, note: "the latest 10 of 20 closed trades are included" }));
    expect(out).not.toContain("lab-row-btn");
    expect(out).toContain("lab-row-num");
    expect(out).toContain("the latest 10 of 20");
  });

  it("names what to check in the Assumptions badge", () => {
    const items = buildAssumptions({
      symbols: ["X"],
      interval: "1h",
      ...config,
      spec: SPEC_TEMPLATES[0].spec,
      requestedBars: 0,
      maxBars: 200_000,
      bars: 1000,
      first: 1_700_000_000,
      last: 1_700_000_000 + 999 * H,
      complete: false,
      leverage: 3,
    });
    const out = html(createElement(AssumptionsCard, { items, title: "This run" }));
    expect(out).toContain("This run");
    expect(out).toContain("Leveraged");
    expect(out).toMatch(/<details[^>]* open=""/);
  });
});
