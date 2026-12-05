import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import NotFound from "./not-found";

describe("not-found page", () => {
  it("says the page is missing and links home, with no default Next.js wording", () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(html).toContain("This page does not exist.");
    expect(html).toContain('href="/"');
    expect(html).not.toMatch(/404|could not be found|next\.js/i);
    expect(html).not.toMatch(/[–—]/);
  });
});
