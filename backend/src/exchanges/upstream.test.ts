import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { Upstream, type UpstreamProtocol } from "./upstream.js";

let wss: WebSocketServer | null = null;

afterEach(async () => {
  for (const c of wss?.clients ?? []) c.terminate();
  await new Promise<void>((resolve) => (wss ? wss.close(() => resolve()) : resolve()));
  wss = null;
});

/** A local venue that records every frame, plus a protocol whose frames are "sub:a,b" / "unsub:a". */
async function venue() {
  const frames: string[] = [];
  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => wss!.once("listening", () => resolve()));
  wss.on("connection", (ws) => ws.on("message", (b) => frames.push(b.toString())));
  const reset = vi.fn();
  const protocol: UpstreamProtocol = {
    name: "test",
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    subscribe: (t) => [`sub:${t.join(",")}`],
    unsubscribe: (t) => [`unsub:${t.join(",")}`],
    parse: () => [],
    reset,
  };
  return { frames, reset, upstream: new Upstream(protocol) };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

describe("Upstream", () => {
  it("keeps parser state when an unsubscribe is cancelled within the batch window", async () => {
    const { frames, reset, upstream } = await venue();
    upstream.subscribe("book.BTC");
    upstream.subscribe("book.ETH");
    await until(() => frames.includes("sub:book.BTC,book.ETH"));
    reset.mockClear();

    upstream.unsubscribe("book.BTC");
    upstream.subscribe("book.BTC");
    upstream.unsubscribe("book.ETH");
    await until(() => frames.includes("unsub:book.ETH"));

    expect(frames.filter((f) => f.includes("book.BTC"))).toEqual(["sub:book.BTC,book.ETH"]);
    expect(reset).toHaveBeenCalledWith("book.ETH");
    expect(reset).not.toHaveBeenCalledWith("book.BTC");
    upstream.unsubscribe("book.BTC");
  });
});
