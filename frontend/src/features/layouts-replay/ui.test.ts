import { describe, expect, it } from "vitest";
import { typing } from "./ui";

const key = (target: Partial<HTMLInputElement> | null) => ({ target }) as unknown as KeyboardEvent;

describe("typing", () => {
  it("is true in text fields", () => {
    expect(typing(key({ tagName: "INPUT", type: "text" }))).toBe(true);
    expect(typing(key({ tagName: "INPUT", type: "search" }))).toBe(true);
    expect(typing(key({ tagName: "INPUT", type: "date" }))).toBe(true);
    expect(typing(key({ tagName: "TEXTAREA" }))).toBe(true);
    expect(typing(key({ tagName: "SELECT" }))).toBe(true);
    expect(typing(key({ tagName: "DIV", isContentEditable: true }))).toBe(true);
  });

  it("is false on checkboxes, radios and buttons, so Escape still closes their popup", () => {
    expect(typing(key({ tagName: "INPUT", type: "checkbox" }))).toBe(false);
    expect(typing(key({ tagName: "INPUT", type: "radio" }))).toBe(false);
    expect(typing(key({ tagName: "INPUT", type: "range" }))).toBe(false);
    expect(typing(key({ tagName: "BUTTON" }))).toBe(false);
    expect(typing(key(null))).toBe(false);
  });
});
