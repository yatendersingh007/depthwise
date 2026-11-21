import { describe, expect, it } from "vitest";
import { chartPalette } from "@/lib/theme";
import type { Drawing } from "./model";
import { DRAWING_COLORS, styleOf } from "./tools";

const text = (color?: string): Drawing => ({ id: "t", type: "text", points: [], color });

describe("styleOf", () => {
  it("resolves an uncolored text drawing to the theme's chart text color", () => {
    expect(styleOf(text()).color).toBe(chartPalette().text);
  });

  it("keeps an explicit color", () => {
    expect(styleOf(text("#3b9eff")).color).toBe("#3b9eff");
  });

  it("offers no near-white swatch that vanishes on the light chart", () => {
    expect(DRAWING_COLORS).not.toContain("#e5e7eb");
  });
});
