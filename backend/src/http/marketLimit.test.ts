import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { marketLimit } from "./marketLimit.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

/** The app's own wiring: the budget on the mount, the handler below it, no strict or case-sensitive routing. */
async function mount() {
  const app = express();
  let reached = 0;
  const market = express.Router();
  market.get("/klines", (_req, res) => {
    reached++;
    res.json({ ok: true });
  });
  market.get("/delta", (_req, res) => {
    reached++;
    res.json({ ok: true });
  });
  app.use("/api", marketLimit({ windowMs: 60_000, max: 5 }), market);
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, reached: () => reached };
}

describe("market budget cost on every spelling of a paged route", () => {
  for (const path of ["/api/klines", "/api/klines/", "/api/Klines", "/api/KLINES/", "/api/delta/", "/api/DELTA"]) {
    it(`charges one unit per 1000 candles for ${path}`, async () => {
      const app = await mount();
      // A 5000-candle read is five upstream pages: it spends the whole budget of five.
      const first = await fetch(`${app.base}${path}?limit=5000`);
      expect(first.status).toBe(200);
      const second = await fetch(`${app.base}${path}?limit=5000`);
      expect(second.status).toBe(429);
      expect(app.reached()).toBe(1);
    });
  }
});
