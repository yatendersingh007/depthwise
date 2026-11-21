import { describe, expect, it } from "vitest";
import { ALERT_HINT, hintFor } from "./hints";

describe("hintFor", () => {
  it("rewords the alert hint for touch: Tap, and no keyboard-only Enter step", () => {
    expect(hintFor(ALERT_HINT, true)).toBe("Tap a price level for a new alert");
  });
  it("rewords drawing hints for touch", () => {
    expect(hintFor("Click a second point to aim it", true)).toBe("Tap a second point to aim it");
  });
  it("leaves mouse wording alone", () => {
    expect(hintFor(ALERT_HINT, false)).toBe(ALERT_HINT);
  });
});
