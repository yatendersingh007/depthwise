import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { baseUrlProblem, guardedHttp, guardedLookup, hostProblem, readText, TransportError } from "./netGuard.js";
import { redactKeys } from "./redact.js";

const DEV = { production: false };
const PROD = { production: true };

const PRIVATE_ADDRESSES = [
  "169.254.169.254", // cloud metadata
  "10.1.2.3",
  "172.16.0.1",
  "172.31.255.254",
  "192.168.1.10",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "fc00::1",
  "fd12:3456::1",
  "fe80::1",
  "::ffff:10.0.0.1", // IPv4-mapped private
];

describe("base URL shape (save time)", () => {
  it("accepts public https URLs and normalises them", () => {
    expect(baseUrlProblem("https://api.example.com/v1/", PROD)).toEqual({ url: "https://api.example.com/v1" });
    expect(baseUrlProblem("  https://llm.example.org  ", PROD)).toEqual({ url: "https://llm.example.org" });
  });

  it("refuses IP literals, local names, credentials, queries and non-https", () => {
    for (const raw of [
      "https://169.254.169.254/latest",
      "https://10.0.0.1/v1",
      "https://8.8.8.8/v1", // any IP literal, public too
      "https://[::1]/v1",
      "https://[fe80::1]/v1",
      "https://metadata.google.internal/v1",
      "https://printer.local/v1",
      "https://intranet/v1",
      "https://user:pass@api.example.com/v1",
      "https://api.example.com/v1?x=1",
      "ftp://api.example.com",
      "not a url",
    ]) {
      expect(baseUrlProblem(raw, DEV), raw).toHaveProperty("problem");
    }
  });

  it("allows http only for localhost, and only outside production", () => {
    expect(baseUrlProblem("http://localhost:11434/v1", DEV)).toEqual({ url: "http://localhost:11434/v1" });
    expect(baseUrlProblem("http://localhost:11434/v1", PROD)).toEqual({ problem: "The base URL must use https." });
    expect(baseUrlProblem("https://localhost/v1", PROD)).toHaveProperty("problem");
    expect(baseUrlProblem("http://api.example.com/v1", DEV)).toHaveProperty("problem");
    expect(baseUrlProblem("http://127.0.0.1:8080/v1", DEV)).toHaveProperty("problem");
  });
});

describe("DNS checks", () => {
  it("refuses a host that resolves to any private, loopback, link-local or metadata address", async () => {
    for (const address of PRIVATE_ADDRESSES) {
      const problem = await hostProblem("https://api.example.com/v1", PROD, async () => ["93.184.216.34", address]);
      expect(problem, address).toMatch(/private or reserved/);
    }
    expect(await hostProblem("https://api.example.com/v1", PROD, async () => ["93.184.216.34"])).toBeNull();
    expect(await hostProblem("https://nope.example.com/v1", PROD, async () => Promise.reject(new Error("ENOTFOUND")))).toMatch(/Couldn't find/);
  });

  it("checks again inside the socket lookup (DNS rebinding)", async () => {
    let answer = ["93.184.216.34"];
    const lookup = guardedLookup(async () => answer);
    const run = () => new Promise<{ err: unknown; address: unknown }>((resolve) => lookup("api.example.com", {}, (err, address) => resolve({ err, address })));
    expect(await run()).toEqual({ err: null, address: "93.184.216.34" });
    answer = ["169.254.169.254"]; // the record changed after the save-time check
    const second = await run();
    expect(second.err).toMatchObject({ code: "EBLOCKED" });
  });

  it("the transport refuses a host that resolves privately, without connecting", async () => {
    const http = guardedHttp({ production: true, resolve: async () => ["10.0.0.7"] });
    await expect(http({ url: "https://api.example.com/v1/models", method: "GET", headers: {} })).rejects.toMatchObject({ kind: "blocked" });
  });

  it("the transport refuses IP literals and plain http in production", async () => {
    const http = guardedHttp({ production: true, resolve: async () => ["93.184.216.34"] });
    await expect(http({ url: "https://169.254.169.254/latest/meta-data", method: "GET", headers: {} })).rejects.toMatchObject({ kind: "blocked" });
    await expect(http({ url: "http://api.example.com/v1/models", method: "GET", headers: {} })).rejects.toMatchObject({ kind: "blocked" });
    await expect(http({ url: "http://localhost:1/v1/models", method: "GET", headers: {} })).rejects.toMatchObject({ kind: "blocked" });
  });
});

describe("transport limits (local test server, development rules)", () => {
  let server: Server | null = null;
  const hits: string[] = [];
  afterEach(async () => {
    hits.length = 0;
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  async function start(handler: (url: string, res: import("node:http").ServerResponse) => void) {
    server = createServer((req, res) => {
      hits.push(req.url ?? "");
      handler(req.url ?? "", res);
    });
    await new Promise<void>((r) => server!.listen(0, r));
    return `http://localhost:${(server.address() as AddressInfo).port}`;
  }

  it("does not follow redirects", async () => {
    const base = await start((url, res) => {
      if (url === "/v1/models") res.writeHead(302, { location: "/v1/elsewhere" }).end();
      else res.end("followed");
    });
    const http = guardedHttp(DEV);
    const err = await http({ url: `${base}/v1/models`, method: "GET", headers: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportError);
    expect((err as TransportError).kind).toBe("redirect");
    expect(hits).toEqual(["/v1/models"]);
  });

  it("stops reading a response that is too large", async () => {
    const base = await start((_url, res) => res.end("x".repeat(5000)));
    const res = await guardedHttp(DEV)({ url: `${base}/v1/models`, method: "GET", headers: {}, maxBytes: 1000 });
    await expect(readText(res)).rejects.toMatchObject({ kind: "too_large" });
  });

  it("times out a provider that stops answering", async () => {
    const base = await start(() => {
      /* never answers */
    });
    const started = Date.now();
    await expect(guardedHttp(DEV)({ url: `${base}/v1/models`, method: "GET", headers: {}, idleTimeoutMs: 150 })).rejects.toMatchObject({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("streams a normal response", async () => {
    const base = await start((_url, res) => {
      res.write("data: a\n\n");
      res.end("data: [DONE]\n\n");
    });
    const res = await guardedHttp(DEV)({ url: `${base}/v1/chat/completions`, method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    expect(await readText(res)).toBe("data: a\n\ndata: [DONE]\n\n");
  });
});

describe("key redaction", () => {
  it("removes every common key shape and any known key", () => {
    const keys = {
      anthropic: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      openai: "sk-proj-abcdefghijklmnop1234567890",
      openrouter: "sk-or-v1-0123456789abcdef0123456789abcdef",
      novita: "sk_abcdefghijklmnopqrstuvwxyz012345",
      groq: "gsk_abcdefghijklmnopqrstuvwxyz0123",
      xai: "xai-abcdefghijklmnopqrstuvwxyz0123",
      google: "AIzaSyA-abcdefghijklmnopqrstuvwxyz012",
      opaque: "8f3a9c0d1e2b4a5f6c7d8e9f0a1b2c3d", // Mistral/Together style: no prefix
    };
    const text = Object.values(keys).join(" | ") + " Authorization: Bearer abc.def.ghi api_key=supersecretvalue";
    const out = redactKeys(text, keys.opaque);
    for (const k of Object.values(keys)) expect(out).not.toContain(k);
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("supersecretvalue");
    expect(out).toContain("sk-ant-[redacted]");
    // A key echoed shortened by the provider loses its long prefix too.
    expect(redactKeys(`Incorrect API key: ${keys.opaque.slice(0, 12)}…`, keys.opaque)).not.toContain(keys.opaque.slice(0, 10));
  });
});
