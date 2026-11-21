import { describe, expect, it } from "vitest";
import { legendStartsCollapsed } from "./legendLayout";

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
