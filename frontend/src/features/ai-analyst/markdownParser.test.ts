import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdownParser";
import { createSseParser } from "./sse";

describe("parseInline", () => {
  it("parses bold, italic, code and safe links", () => {
    expect(parseInline("**Up 2%** on *low* volume, `RSI 71`, [docs](https://example.com)")).toEqual([
      { t: "strong", c: [{ t: "text", v: "Up 2%" }] },
      { t: "text", v: " on " },
      { t: "em", c: [{ t: "text", v: "low" }] },
      { t: "text", v: " volume, " },
      { t: "code", v: "RSI 71" },
      { t: "text", v: ", " },
      { t: "link", href: "https://example.com", c: [{ t: "text", v: "docs" }] },
    ]);
  });

  it("leaves unsafe links, unclosed markers and snake_case as text", () => {
    expect(parseInline("[x](javascript:alert(1))")).toEqual([{ t: "text", v: "[x](javascript:alert(1))" }]);
    expect(parseInline("**streaming")).toEqual([{ t: "text", v: "**streaming" }]);
    expect(parseInline("open_interest_value")).toEqual([{ t: "text", v: "open_interest_value" }]);
    expect(parseInline("2 * 3 * 4")).toEqual([{ t: "text", v: "2 * 3 * 4" }]);
  });
});

describe("parseMarkdown", () => {
  it("parses headings, lists, quotes, code, rules and paragraphs", () => {
    const md = "## Setup\nTrend is up\nand steady.\n\n- one\n- two\n  continued\n\n1. first\n2. second\n\n> note\n\n```\ncode\n```\n---";
    expect(parseMarkdown(md).map((b) => b.t)).toEqual(["h", "p", "ul", "ol", "quote", "code", "hr"]);
    const blocks = parseMarkdown(md);
    expect(blocks[1]).toEqual({ t: "p", c: [{ t: "text", v: "Trend is up and steady." }] });
    expect(blocks[2]).toEqual({ t: "ul", items: [[{ t: "text", v: "one" }], [{ t: "text", v: "two continued" }]] });
    expect(blocks[5]).toEqual({ t: "code", v: "code" });
  });

  it("parses tables and an unterminated code fence", () => {
    const blocks = parseMarkdown("| Level | Price |\n|---|---:|\n| R1 | 101 |\n| S1 | 97 |\n\n```\npartial");
    expect(blocks[0]).toEqual({
      t: "table",
      head: [[{ t: "text", v: "Level" }], [{ t: "text", v: "Price" }]],
      rows: [
        [[{ t: "text", v: "R1" }], [{ t: "text", v: "101" }]],
        [[{ t: "text", v: "S1" }], [{ t: "text", v: "97" }]],
      ],
    });
    expect(blocks[1]).toEqual({ t: "code", v: "partial" });
  });
});

describe("createSseParser", () => {
  it("handles events split across chunks, comments and CRLF", () => {
    const got: [string, string][] = [];
    const push = createSseParser((e, d) => got.push([e, d]));
    push('event: text\ndata: {"delta":"he');
    push('llo"}\n\n: ping\n\nevent: done\r\ndata: {}\r\n\r\n');
    push("data: plain\n\n");
    expect(got).toEqual([
      ["text", '{"delta":"hello"}'],
      ["done", "{}"],
      ["message", "plain"],
    ]);
  });
});
