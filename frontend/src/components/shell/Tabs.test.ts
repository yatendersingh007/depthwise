import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ErrorBoundary from "@/components/ErrorBoundary";
import { tabAdornment } from "./Tabs";

describe("tabAdornment", () => {
  it("passes an absent icon or badge through untouched", () => {
    expect(tabAdornment(undefined, "x")).toBeUndefined();
    expect(tabAdornment(null, "x")).toBeNull();
  });

  it("wraps a badge in a boundary whose fallback is null, adding no markup when healthy", () => {
    const badge = createElement("span", { className: "badge" }, "3");
    const wrapped = tabAdornment(badge, "tab badge");
    expect(isValidElement(wrapped)).toBe(true);
    const el = wrapped as ReactElement<{ fallback?: unknown }>;
    expect(el.type).toBe(ErrorBoundary);
    expect(el.props.fallback).toBeNull();
    expect(renderToStaticMarkup(wrapped as never)).toBe(renderToStaticMarkup(badge));
  });

  it("a crashed badge boundary renders nothing while the sibling title still renders", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const el = tabAdornment(createElement("b", null, "x"), "tab badge") as ReactElement<{ fallback?: unknown }>;
    const boundary = new ErrorBoundary(el.props as ConstructorParameters<typeof ErrorBoundary>[0]);
    const error = new Error("boom");
    boundary.state = ErrorBoundary.getDerivedStateFromError(error);
    boundary.componentDidCatch(error, { componentStack: "" });
    expect(boundary.render()).toBeNull();
    const html = renderToStaticMarkup(
      createElement("button", null, boundary.render() as never, createElement("span", { className: "pill-tab-title" }, "Tab")),
    );
    expect(html).toBe('<button><span class="pill-tab-title">Tab</span></button>');
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
