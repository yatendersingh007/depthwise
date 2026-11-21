import { describe, expect, it } from "vitest";
import type { ReplaySession } from "@/features/layouts-replay/replay/store";
import { cellIndexOf, cellRewound } from "./cell";

/** A stand-in chart element inside page.tsx's `data-cell` wrapper. */
const inCell = (cell: string | null) => ({ closest: () => (cell == null ? null : { dataset: { cell } }) }) as unknown as Element;
const session = (patch: Partial<ReplaySession>) => ({ phase: "active", cell: 1, symbol: "BTCUSDT", ...patch }) as ReplaySession;

describe("price alert tool during Rewind", () => {
  it("finds the grid cell of a chart element", () => {
    expect(cellIndexOf(inCell("2"))).toBe(2);
    expect(cellIndexOf(inCell(null))).toBe(-1);
    expect(cellIndexOf(null)).toBe(-1);
  });

  it("is off only on the cell Rewind owns", () => {
    expect(cellRewound(session({}), inCell("1"), "BTCUSDT")).toBe(true);
    expect(cellRewound(session({ phase: "loading" }), inCell("1"), "BTCUSDT")).toBe(true);
    expect(cellRewound(session({}), inCell("0"), "BTCUSDT")).toBe(false);
    expect(cellRewound(session({}), inCell("1"), "ETHUSDT")).toBe(false);
    expect(cellRewound(session({ phase: "selecting" }), inCell("1"), "BTCUSDT")).toBe(false);
    expect(cellRewound(null, inCell("1"), "BTCUSDT")).toBe(false);
  });
});
