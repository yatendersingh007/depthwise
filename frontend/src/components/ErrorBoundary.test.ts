import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ErrorBoundary, { isChunkLoadError, resetKeysChanged } from "./ErrorBoundary";

/** A panel whose render throws, and one that renders fine. */
const Broken = () => {
  throw new Error("boom");
};
const Healthy = ({ name }: { name: string }) => createElement("p", null, `${name} ok`);

/**
 * react-dom/server does not run error boundaries and there is no DOM in this project's test setup, so this
 * drives the boundary the way React's commit phase does: a throw in the children yields
 * getDerivedStateFromError, componentDidCatch is told, and render() then returns the fallback.
 */
function crashedBoundary(props: ConstructorParameters<typeof ErrorBoundary>[0], error: unknown) {
  const boundary = new ErrorBoundary(props);
  boundary.state = ErrorBoundary.getDerivedStateFromError(error);
  boundary.componentDidCatch(error, { componentStack: "\n    at Broken" });
  return boundary;
}

describe("ErrorBoundary", () => {
  it("renders its children while nothing has thrown", () => {
    const boundary = new ErrorBoundary({ children: createElement(Healthy, { name: "a" }) });
    expect(renderToStaticMarkup(boundary.render() as never)).toBe("<p>a ok</p>");
  });

  it("a panel that throws shows the fallback while its sibling still renders", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The sibling is a plain element next to the boundary, exactly as the tab panels and chart cells are.
    let thrown: unknown;
    try {
      renderToStaticMarkup(createElement(Broken));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    const boundary = crashedBoundary({ label: "test panel", children: createElement(Broken) }, thrown);
    const html = renderToStaticMarkup(
      createElement("div", null, boundary.render() as never, createElement(Healthy, { name: "sibling" })),
    );
    expect(html).toContain("This panel hit an error.");
    expect(html).toContain("Reload panel");
    expect(html).toContain("<p>sibling ok</p>");
    expect(html).not.toContain("boom");
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("Reload panel clears the error so the children render again", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const boundary = crashedBoundary({ children: createElement(Healthy, { name: "b" }) }, new Error("boom"));
    const setState = vi.spyOn(boundary, "setState").mockImplementation((s) => void Object.assign(boundary.state, s));
    boundary.reload();
    expect(setState).toHaveBeenCalledWith({ error: null });
    expect(renderToStaticMarkup(boundary.render() as never)).toBe("<p>b ok</p>");
    log.mockRestore();
  });

  it("uses a custom fallback, passing it the reload action", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const plain = crashedBoundary({ fallback: createElement("i", null, "custom") }, new Error("x"));
    expect(renderToStaticMarkup(plain.render() as never)).toBe("<i>custom</i>");
    const none = crashedBoundary({ fallback: null }, new Error("x"));
    expect(none.render()).toBeNull();
    const fn = crashedBoundary({ fallback: (reload) => createElement("b", { "data-has-reload": typeof reload }) }, new Error("x"));
    expect(renderToStaticMarkup(fn.render() as never)).toBe('<b data-has-reload="function"></b>');
    log.mockRestore();
  });

  it("recognises failed chunk loads, not ordinary errors", () => {
    expect(isChunkLoadError(Object.assign(new Error("Loading chunk 12 failed."), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: /_next/static/x.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("boom"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError("ChunkLoadError")).toBe(false);
  });
});

describe("ErrorBoundary resetKeys", () => {
  const stub = (boundary: ErrorBoundary) =>
    vi.spyOn(boundary, "setState").mockImplementation((s) => void Object.assign(boundary.state, s));

  it("resetKeysChanged compares shallowly", () => {
    expect(resetKeysChanged(["BTC", "1h"], ["BTC", "1h"])).toBe(false);
    expect(resetKeysChanged(["BTC", "1h"], ["BTC", "5m"])).toBe(true);
    expect(resetKeysChanged(["BTC", "1h"], ["ETH", "1h"])).toBe(true);
    expect(resetKeysChanged(["a"], ["a", "b"])).toBe(true);
    expect(resetKeysChanged(undefined, undefined)).toBe(false);
    expect(resetKeysChanged(undefined, [])).toBe(false);
    expect(resetKeysChanged(undefined, ["a"])).toBe(true);
  });

  it("clears the error when a key changes while in error state", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const props = { resetKeys: ["BTC", "1h"], children: createElement(Healthy, { name: "c" }) };
    const boundary = crashedBoundary(props, new Error("boom"));
    const setState = stub(boundary);
    Object.assign(boundary, { props: { ...props, resetKeys: ["BTC", "5m"] } });
    boundary.componentDidUpdate(props);
    expect(setState).toHaveBeenCalledWith({ error: null });
    expect(renderToStaticMarkup(boundary.render() as never)).toBe("<p>c ok</p>");
    log.mockRestore();
  });

  it("keeps the fallback when the keys are unchanged", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const props = { resetKeys: ["BTC", "1h"] };
    const boundary = crashedBoundary(props, new Error("boom"));
    const setState = stub(boundary);
    Object.assign(boundary, { props: { resetKeys: ["BTC", "1h"] } });
    boundary.componentDidUpdate(props);
    expect(setState).not.toHaveBeenCalled();
    expect(boundary.state.error).not.toBeNull();
    log.mockRestore();
  });

  it("does nothing on a key change while healthy", () => {
    const boundary = new ErrorBoundary({ resetKeys: ["a"] });
    const setState = stub(boundary);
    Object.assign(boundary, { props: { resetKeys: ["b"] } });
    boundary.componentDidUpdate({ resetKeys: ["a"] });
    expect(setState).not.toHaveBeenCalled();
  });
});
