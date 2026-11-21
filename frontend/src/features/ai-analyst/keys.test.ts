import { describe, expect, it } from "vitest";
import { ALERT_KEY, TOOLS, isAlertKey } from "@/features/drawings/tools";
import { AI_RANGE_KEY, isRangeToolChord, isTypingTarget } from "./keys";

const chord = (code: string, target: unknown = { tagName: "BODY" }, mods: Partial<{ alt: boolean; shift: boolean; ctrl: boolean; meta: boolean }> = {}) => ({
  altKey: mods.alt ?? true,
  shiftKey: mods.shift ?? false,
  ctrlKey: mods.ctrl ?? false,
  metaKey: mods.meta ?? false,
  code,
  target: target as EventTarget,
});

describe("analyst range-tool chord", () => {
  it("no longer arms on Alt+E (the Ellipse drawing tool)", () => {
    expect(isRangeToolChord(chord("KeyE"))).toBe(false);
  });

  it("arms on Alt+Q only, with no other modifier", () => {
    expect(isRangeToolChord(chord("KeyQ"))).toBe(true);
    expect(isRangeToolChord(chord("KeyQ", undefined, { alt: false }))).toBe(false);
    expect(isRangeToolChord(chord("KeyQ", undefined, { shift: true }))).toBe(false);
    expect(isRangeToolChord(chord("KeyQ", undefined, { ctrl: true }))).toBe(false);
  });

  it("does nothing inside an input, text area, select or editable element", () => {
    for (const target of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "select" }, { tagName: "DIV", isContentEditable: true }]) {
      expect(isTypingTarget(target as unknown as EventTarget)).toBe(true);
      expect(isRangeToolChord(chord("KeyQ", target))).toBe(false);
    }
    expect(isTypingTarget(null)).toBe(false);
  });

  it("does not collide with any drawing tool shortcut", () => {
    const taken = TOOLS.filter((t) => t.key && !t.key.shift).map((t) => t.key!.code);
    expect(taken).toContain("KeyE");
    expect(taken).not.toContain(AI_RANGE_KEY.code);
  });

  it("is not the alert chord, and neither chord fires the other", () => {
    expect(ALERT_KEY.code).not.toBe(AI_RANGE_KEY.code);
    expect(isRangeToolChord(chord(ALERT_KEY.code))).toBe(false);
    expect(isAlertKey(chord(AI_RANGE_KEY.code))).toBe(false);
  });

  it("ignores Alt+E, the old chord, inside and outside fields", () => {
    expect(isRangeToolChord(chord("KeyE", { tagName: "INPUT" }))).toBe(false);
    expect(isRangeToolChord(chord("KeyE", { tagName: "CANVAS" }))).toBe(false);
  });
});
