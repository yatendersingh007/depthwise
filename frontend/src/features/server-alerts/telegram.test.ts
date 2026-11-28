import { describe, expect, it } from "vitest";
import { LINK_AGAIN_NOTICE, linkCommand, linkInstruction, linkStatus, minutesLeft } from "./telegram";

describe("Telegram link wording", () => {
  it("tells the user what to send and where", () => {
    expect(linkCommand("abc_DEF-123")).toBe("/start abc_DEF-123");
    expect(linkInstruction("abc", "depthwise_bot")).toBe("Send /start abc to @depthwise_bot");
    expect(linkInstruction("abc", null)).toBe("Send /start abc to the bot");
  });

  it("uses plain copy without dashes", () => {
    for (const text of [LINK_AGAIN_NOTICE, linkStatus(true), linkStatus(false), linkInstruction("c", "b_bot")]) expect(text).not.toMatch(/[–—]/);
    expect(LINK_AGAIN_NOTICE).toBe("Link Telegram again to keep getting alerts there");
    expect([linkStatus(true), linkStatus(false)]).toEqual(["Linked", "Not linked"]);
  });

  it("counts the minutes a code has left", () => {
    expect(minutesLeft(1_000 + 10 * 60_000, 1_000)).toBe(10);
    expect(minutesLeft(1_000 + 61_000, 1_000)).toBe(2);
    expect(minutesLeft(1_000 + 1, 1_000)).toBe(1);
    expect(minutesLeft(1_000, 1_000)).toBe(0);
    expect(minutesLeft(500, 1_000)).toBe(0);
  });
});
