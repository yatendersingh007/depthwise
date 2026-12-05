import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import LegalLinks from "./LegalLinks";

describe("LegalLinks", () => {
  it("links every legal page, opening each in a new tab safely", () => {
    const html = renderToStaticMarkup(createElement(LegalLinks));
    for (const href of ["/terms", "/privacy", "/refund", "/pricing", "/risk-disclosure", "/about", "/contact"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain('aria-label="Legal"');
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(7);
    expect(html).not.toMatch(/[–—]/);
  });
});
