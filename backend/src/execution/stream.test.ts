import type { IncomingMessage } from "node:http";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startTestApp, TEST_ORIGIN } from "../test/harness.js";
import type { ExecutionService } from "./service.js";
import { executionChannel } from "./stream.js";

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeEach(async () => {
  app = await startTestApp();
});
afterEach(() => app.close());

// No exchange key: the feed settles in "idle", which is all these tests need.
const service = {
  events: new EventEmitter(),
  mode: () => "testnet",
  client: () => {
    throw new Error("No exchange connected");
  },
} as unknown as ExecutionService;

const socket = () => {
  const frames: { event: string; message?: string }[] = [];
  const ws = { readyState: WebSocket.OPEN, send: (data: string) => frames.push(JSON.parse(data)) } as unknown as WebSocket;
  return { ws, frames };
};

const upgrade = (cookie: string) => ({ headers: { cookie, origin: TEST_ORIGIN } }) as unknown as IncomingMessage;

describe("execution channel", () => {
  it("drops a joined socket as soon as its session is revoked", async () => {
    const c = app.client();
    await c.register();
    const channel = executionChannel(app.ctx, service);
    const { ws, frames } = socket();
    channel.subscribe(ws, upgrade(c.cookie));
    expect(frames.at(-1)?.message).not.toBe("Sign in required");

    const before = frames.length;
    await c.post("/api/auth/logout");
    expect(frames.slice(before)).toContainEqual(expect.objectContaining({ event: "status", message: "Signed out" }));
  });

  it("keeps sockets of other, still-active sessions", async () => {
    const a = app.client();
    await a.register();
    const b = app.client();
    await b.post("/api/auth/login", { email: "trader@example.com", password: "correct horse battery" });
    const channel = executionChannel(app.ctx, service);
    const first = socket();
    const second = socket();
    channel.subscribe(first.ws, upgrade(a.cookie));
    channel.subscribe(second.ws, upgrade(b.cookie));

    await a.post("/api/auth/logout");
    expect(first.frames.at(-1)?.message).toBe("Signed out");
    expect(second.frames.map((f) => f.message)).not.toContain("Signed out");
  });
});
