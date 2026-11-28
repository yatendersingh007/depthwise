import { describe, expect, it } from "vitest";
import type { OpenTrade, Trade } from "./engine";
import { tradesToCsv } from "./metrics";

/** Records and cells of an RFC 4180 style CSV (quote aware, so a quoted newline stays in its cell). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

const TRIGGER = /^[=+\-@\t\r]/;
const T0 = 1_700_000_000;

const trade = (extra: Partial<Trade> = {}): Trade => ({
  symbol: "BTCUSDT",
  side: "long",
  entryTime: T0,
  entryPrice: 100,
  exitTime: T0 + 3600,
  exitPrice: 95,
  exitReason: "signal",
  entryReason: "breakout",
  qty: 1,
  pnl: -5,
  pnlPct: -5,
  fees: 0.2,
  bars: 1,
  mfePct: 1,
  maePct: -6,
  ...extra,
});
const open = (extra: Partial<OpenTrade> = {}): OpenTrade => ({
  symbol: "ETHUSDT",
  side: "short",
  entryTime: T0,
  entryPrice: 10,
  entryReason: "x",
  qty: 1,
  markTime: T0 + 3600,
  markPrice: 11,
  pnl: -1,
  pnlPct: -10,
  fees: 0,
  bars: 1,
  mfePct: 0,
  maePct: -10,
  ...extra,
});

describe("tradesToCsv formula neutralising", () => {
  it("prefixes a single quote on hostile text cells (symbol, entry reason, exit note)", () => {
    const csv = tradesToCsv([trade({ symbol: "=1+1", entryReason: "@SUM(1)", exitNote: "-2+3" })], {
      open: [open({ symbol: "+cmd|' /C calc'!A0", entryReason: "\tTAB" })],
    });
    const [, closed, openRow] = parseCsv(csv);
    expect(closed[1]).toBe("'=1+1");
    expect(closed[6]).toBe("'@SUM(1)");
    expect(closed[10]).toBe("'-2+3");
    expect(openRow[1]).toBe("'+cmd|' /C calc'!A0");
    expect(openRow[6]).toBe("'\tTAB");
  });

  it("quotes a cell holding a bare carriage return and neutralises it", () => {
    const csv = tradesToCsv([trade({ entryReason: "\r=evil" })]);
    expect(parseCsv(csv)[1][6]).toBe("'\r=evil");
    // A bare CR is a line break to a spreadsheet: it must sit inside a quoted cell.
    expect(csv).toContain('"\'\r=evil"');
  });

  it("keeps real numbers and negative numeric columns as numbers", () => {
    const csv = tradesToCsv([trade({ entryPrice: -1.5, pnl: -5, pnlPct: -2.5, maePct: -6 })]);
    const row = parseCsv(csv)[1];
    expect(row[5]).toBe("-1.5");
    expect(row[12]).toBe("-5.0000");
    expect(row[13]).toBe("-2.5000");
    expect(row[19]).toBe("-6.0000");
    expect(row[20]).toBe("-5.0000");
    for (const i of [0, 5, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) expect(row[i].startsWith("'")).toBe(false);
  });

  it("leaves ordinary text and the existing quoting alone", () => {
    const csv = tradesToCsv([trade({ entryReason: 'say "hi", ok', exitNote: "fine" })]);
    const row = parseCsv(csv)[1];
    expect(row[6]).toBe('say "hi", ok');
    expect(row[10]).toBe("fine");
  });

  it("never lets an assumption label or value start a physical line with a formula trigger", () => {
    const csv = tradesToCsv([trade()], {
      assumptions: [
        { key: "symbols", label: "x\n=cmd", value: "ok" },
        { key: "capital", label: "y", value: "a\r@SUM(1)" },
        { key: "sizing", label: "z\r\n+1", value: "b\n-2+3" },
      ],
    });
    for (const line of csv.split(/\r\n|\r|\n/)) expect(line).not.toMatch(TRIGGER);
    const headers = csv.split(/\r\n|\r|\n/).filter((l) => l.startsWith("#"));
    expect(headers).toHaveLength(5); // title, three assumptions, and the "#" column header
  });
});
