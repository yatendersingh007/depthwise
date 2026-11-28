import { describe, expect, it } from "vitest";
import { startTestApp } from "../test/harness.js";

/**
 * Security validation A, lead 14: X-Forwarded-For on a directly reachable backend port. The code
 * defence is the shipped default (TRUST_PROXY unset, so the header is ignored); with a hop count
 * Express believes the rightmost entry, which a client with no proxy in front controls. That second
 * case is Express working as documented and is only safe when port 4000 is reachable from the proxy
 * alone (see DEPLOY.md), so it is pinned here as a characterisation, not fixed in code.
 */
const login = (base: string, forwarded: string) =>
  fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": forwarded },
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong password" }),
  }).then((r) => r.status);

const LIMIT = { windowMs: 60_000, max: 3 };

describe("X-Forwarded-For and the login limiter", () => {
  it("is ignored when TRUST_PROXY is unset (the shipped default): a spoofed header cannot mint budgets", async () => {
    const app = await startTestApp({ bcryptRounds: 4, loginLimit: LIMIT });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) statuses.push(await login(app.base, `203.0.113.${i}`));
      expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    } finally {
      await app.close();
    }
  });

  it("with a hop count and no proxy in front, a client-set rightmost entry picks its own budget (why 4000 must not be public)", async () => {
    const app = await startTestApp({ bcryptRounds: 4, loginLimit: LIMIT }, undefined, { trustProxy: 1 });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) statuses.push(await login(app.base, `203.0.113.${i}`));
      expect(statuses.filter((s) => s === 429)).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
