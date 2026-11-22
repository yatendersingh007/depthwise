import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { startTestApp } from "../test/harness.js";
import { createTestOutbox, firstLink, testOutboxRouter } from "./testOutbox.js";
import { memoryTransport } from "./transports.js";

const msg = (to: string, text: string) => ({ to, from: "Depthwise <t@localhost>", subject: "s", text });

describe("test outbox", () => {
  it("keeps what the wrapped transport sent, newest first, filtered by recipient", async () => {
    const inner = memoryTransport();
    const outbox = createTestOutbox(3);
    const t = outbox.wrap(inner);
    expect(t.name).toBe("memory");
    await t.send(msg("a@x.com", "one https://app/reset-password#token=1"));
    await t.send(msg("B@x.com", "two"));
    await t.send(msg("a@x.com", "three"));
    expect(inner.sent).toHaveLength(3);
    expect(outbox.list("A@X.COM").map((m) => m.text)).toEqual(["three", "one https://app/reset-password#token=1"]);
    await t.send(msg("c@x.com", "four"));
    // Bounded: the oldest message is dropped.
    expect(outbox.list().map((m) => m.text)).toEqual(["four", "three", "two"]);
  });

  it("does not keep a message the transport failed to send", async () => {
    const outbox = createTestOutbox();
    const t = outbox.wrap({ name: "off", send: async () => Promise.reject(new Error("no")) });
    await expect(t.send(msg("a@x.com", "x"))).rejects.toThrow("no");
    expect(outbox.list()).toEqual([]);
  });

  it("finds the first link in a body", () => {
    expect(firstLink("Hi\n\nOpen:\nhttp://localhost:3100/verify-email#token=abc%2B1\n\nBye")).toBe("http://localhost:3100/verify-email#token=abc%2B1");
    expect(firstLink("no link")).toBeUndefined();
  });

  it("serves GET /mail with the link pulled out", async () => {
    const outbox = createTestOutbox();
    await outbox.wrap(memoryTransport()).send(msg("a@x.com", "Reset:\nhttps://app/reset-password#token=t1\n"));
    const app = express().use(testOutboxRouter(outbox));
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mail?to=a@x.com`);
      const body = (await res.json()) as { messages: { link: string }[] };
      expect(body.messages).toHaveLength(1);
      expect(body.messages[0].link).toBe("https://app/reset-password#token=t1");
    } finally {
      server.close();
    }
  });

  it("is not mounted unless the context carries an outbox", async () => {
    const app = await startTestApp();
    try {
      expect(app.ctx.testOutbox).toBeUndefined();
      const res = await app.client().get("/api/test/mail");
      expect(res.status).toBe(404);
    } finally {
      await app.close();
    }
    // And with one, it answers.
    const harness = await startTestApp();
    try {
      harness.ctx.testOutbox = createTestOutbox();
      const server = createServer(createApp(harness.ctx));
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/test/mail`);
      expect(res.status).toBe(200);
      server.close();
    } finally {
      await harness.close();
    }
  });
});
