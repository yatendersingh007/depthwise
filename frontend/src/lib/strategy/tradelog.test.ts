import { describe, expect, it } from "vitest";
import type { OpenTrade, Trade } from "./engine";
import { DEFAULT_HIDDEN, buildLogRows, formatDuration, nextLogSort, sanitizeHidden, sortLogRows, visibleColumns } from "./tradelog";

const T0 = 1_700_000_000;
const trade = (i: number, side: "long" | "short", pnl: number, hours: number, extra: Partial<Trade> = {}): Trade => ({
  symbol: "X",
  side,
  entryTime: T0 + i * 3600 * 10,
  entryPrice: 100,
  exitTime: T0 + i * 3600 * 10 + hours * 3600,
  exitPrice: 100 + pnl,
  exitReason: "signal",
  entryReason: "test",
  qty: 1,
  pnl,
  pnlPct: pnl,
  fees: 0.2,
  bars: hours,
  mfePct: Math.max(0, pnl) + 1,
  maePct: Math.min(0, pnl) - 1,
  ...extra,
});
const open: OpenTrade = {
  symbol: "X",
  side: "long",
  entryTime: T0 + 100 * 3600,
  entryPrice: 100,
  entryReason: "test",
  qty: 1,
  markTime: T0 + 103 * 3600,
  markPrice: 97,
  pnl: -3,
  pnlPct: -3,
  fees: 0.1,
  bars: 3,
  mfePct: 0.5,
  maePct: -4,
};
const trades = [trade(0, "long", 5, 2), trade(1, "short", -2, 30), trade(2, "long", 4, 1)];

describe("trade log model (strategy-26)", () => {
  it("numbers rows by close order, sums closed P&L and leaves open positions out of the running total", () => {
    const rows = buildLogRows(trades, [open]);
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3, 4]);
    expect(rows.map((r) => r.cumPnl)).toEqual([5, 3, 7, null]);
    expect(rows[1].duration).toBe(30 * 3600);
    expect(rows[3].open).toBe(true);
    expect(rows[3].exitPrice).toBe(97);
    expect(rows[3].duration).toBe(3 * 3600);
  });

  it("defaults to newest first with open positions on top", () => {
    expect(sortLogRows(buildLogRows(trades, [open]), null).map((r) => r.n)).toEqual([4, 3, 2, 1]);
  });

  it("sorts by any sortable column, nulls last, and cycles back to the default", () => {
    const rows = buildLogRows(trades, [open]);
    expect(sortLogRows(rows, { col: "pnl", dir: "desc" }).map((r) => r.pnl)).toEqual([5, 4, -2, -3]);
    expect(sortLogRows(rows, { col: "pnl", dir: "asc" }).map((r) => r.pnl)).toEqual([-3, -2, 4, 5]);
    expect(sortLogRows(rows, { col: "duration", dir: "desc" })[0].n).toBe(2);
    // The open position has no cumulative closed P&L or exit time: it goes last either way.
    expect(sortLogRows(rows, { col: "cumPnl", dir: "asc" }).at(-1)!.open).toBe(true);
    expect(sortLogRows(rows, { col: "exitTime", dir: "desc" }).at(-1)!.open).toBe(true);
    expect(sortLogRows(rows, { col: "side", dir: "asc" }).map((r) => r.side)).toEqual(["long", "long", "long", "short"]);

    let s = nextLogSort(null, "pnl");
    expect(s).toEqual({ col: "pnl", dir: "desc" });
    s = nextLogSort(s, "pnl");
    expect(s).toEqual({ col: "pnl", dir: "asc" });
    expect(nextLogSort(s, "pnl")).toBeNull();
    expect(nextLogSort(null, "side")).toEqual({ col: "side", dir: "asc" });
    expect(nextLogSort(s, "side")).toEqual({ col: "side", dir: "asc" });
    // Reason columns are not sortable.
    expect(nextLogSort(null, "entryReason")).toBeNull();
  });

  it("chooses columns: defaults, the symbol column only for portfolios, unknown ids dropped", () => {
    const ids = (hidden: Parameters<typeof visibleColumns>[0], multi: boolean) => visibleColumns(hidden, multi).map((c) => c.id);
    expect(ids(DEFAULT_HIDDEN, false)).not.toContain("symbol");
    expect(ids(DEFAULT_HIDDEN, true)).toContain("symbol");
    expect(ids(DEFAULT_HIDDEN, false)).toEqual(expect.arrayContaining(["duration", "cumPnl", "pnl"]));
    expect(ids(DEFAULT_HIDDEN, false)).not.toContain("mfe");
    expect(ids([], false)).toEqual(expect.arrayContaining(["mfe", "mae", "fees", "bars"]));
    expect(sanitizeHidden(["mfe", "bogus", "mfe", 3])).toEqual(["mfe"]);
    expect(sanitizeHidden("nope")).toEqual([...DEFAULT_HIDDEN]);
  });

  it("formats durations compactly", () => {
    expect(formatDuration(0)).toBe("0m");
    expect(formatDuration(45 * 60)).toBe("45m");
    expect(formatDuration(5 * 3600 + 12 * 60)).toBe("5h 12m");
    expect(formatDuration(3 * 3600)).toBe("3h");
    expect(formatDuration(76 * 3600)).toBe("3d 4h");
    expect(formatDuration(48 * 3600)).toBe("2d");
    expect(formatDuration(Number.NaN)).toBe("0m");
  });
});
