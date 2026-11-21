import { describe, expect, it } from "vitest";
import { escClosesOverlay, overlayTitle } from "./OverlayHost";

/** A stand-in for a DOM element: `closest` answers whether it sits inside an `[data-esc-layer]`. */
const el = (insideLayer: boolean) => ({ closest: (sel: string) => (insideLayer && sel === "[data-esc-layer]" ? {} : null) });

describe("OverlayHost Escape layering", () => {
  it("Esc closes the overlay from an ordinary field", () => {
    expect(escClosesOverlay({ key: "Escape", defaultPrevented: false, target: el(false) as unknown as EventTarget })).toBe(true);
  });

  it("Esc inside [data-esc-layer] does not close the overlay", () => {
    expect(escClosesOverlay({ key: "Escape", defaultPrevented: false, target: el(true) as unknown as EventTarget })).toBe(false);
  });

  it("an Esc something already handled does not close it either", () => {
    expect(escClosesOverlay({ key: "Escape", defaultPrevented: true, target: el(false) as unknown as EventTarget })).toBe(false);
  });

  it("other keys and targets without closest are handled safely", () => {
    expect(escClosesOverlay({ key: "Enter", defaultPrevented: false, target: el(false) as unknown as EventTarget })).toBe(false);
    expect(escClosesOverlay({ key: "Escape", defaultPrevented: false, target: null })).toBe(true);
    expect(escClosesOverlay({ key: "Escape", defaultPrevented: false, target: {} as EventTarget })).toBe(true);
  });
});

describe("overlay titles", () => {
  it("uses the opener's title when given", () => {
    expect(overlayTitle("Alert", { overlayTitle: "New alert · BTCUSDT · 1h" })).toBe("New alert · BTCUSDT · 1h");
    expect(overlayTitle("Alert", { overlayTitle: "  " })).toBe("Alert");
    expect(overlayTitle("Alert", null)).toBe("Alert");
    expect(overlayTitle("Alert", { overlayTitle: 3 })).toBe("Alert");
  });
});
