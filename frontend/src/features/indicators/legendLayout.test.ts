import { describe, expect, it } from "vitest";
import { legendAfterResize, legendStartsCollapsed, type LegendCollapse } from "./legendLayout";

describe("legendStartsCollapsed", () => {
  it("collapses on a phone-width cell and in short grid cells", () => {
    expect(legendStartsCollapsed(390, 600)).toBe(true);
    expect(legendStartsCollapsed(900, 200)).toBe(true);
  });
  it("stays expanded on a roomy desktop cell or before layout", () => {
    expect(legendStartsCollapsed(1200, 700)).toBe(false);
    expect(legendStartsCollapsed(0, 0)).toBe(false);
  });
});

describe("legendAfterResize (a bottom panel shortens the chart)", () => {
  const open: LegendCollapse = { collapsed: false, auto: false, manual: false };

  it("folds the legend when the cell becomes short, and reopens it when the room comes back", () => {
    const short = legendAfterResize(open, 1000, 340);
    expect(short).toEqual({ collapsed: true, auto: true, manual: false });
    expect(legendAfterResize(short, 1000, 340)).toBe(short); // already folded: unchanged
    expect(legendAfterResize(short, 1000, 700)).toEqual({ collapsed: false, auto: false, manual: false });
  });

  it("leaves a roomy cell alone, and ignores sizes before layout", () => {
    expect(legendAfterResize(open, 1200, 700)).toBe(open);
    expect(legendAfterResize(open, 0, 0)).toBe(open);
  });

  it("never fights the user: a manual toggle wins over cell size", () => {
    const userOpened: LegendCollapse = { collapsed: false, auto: false, manual: true };
    expect(legendAfterResize(userOpened, 1000, 300)).toBe(userOpened);
    const userFolded: LegendCollapse = { collapsed: true, auto: false, manual: true };
    expect(legendAfterResize(userFolded, 1000, 800)).toBe(userFolded);
  });

  it("does not reopen a legend the user folded before the cell changed", () => {
    const folded: LegendCollapse = { collapsed: true, auto: false, manual: false };
    expect(legendAfterResize(folded, 1000, 800)).toBe(folded);
  });
});
