import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { isBlockedAddress, webhookUrlProblem } from "./ssrf.js";
import { isJsonText, messageBody, sendWebhook, sendWebhookBody, SIGNATURE_HEADER, signPayload, TIMESTAMP_HEADER } from "./webhook.js";

describe("SSRF guard", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "fc12::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
    "2001:db8::1",
    "not-an-ip",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isBlockedAddress(ip)).toBe(false),
  );

  it("rejects bad webhook URLs before saving", () => {
    expect(webhookUrlProblem("https://hooks.example.com/x")).toBeNull();
    expect(webhookUrlProblem("ftp://example.com")).toMatch(/http/);
    expect(webhookUrlProblem("http://127.0.0.1:8080/")).toMatch(/private/);
    expect(webhookUrlProblem("http://[::1]/")).toMatch(/private/);
    expect(webhookUrlProblem("http://localhost/")).toMatch(/local/);
    expect(webhookUrlProblem("https://user:pw@example.com/")).toMatch(/credentials/);
    expect(webhookUrlProblem("nope")).toMatch(/full URL/);
  });

  it("refuses to send to a private address", async () => {
    const r = await sendWebhook("http://127.0.0.1:9/hook", "s", {}, { backoffMs: [] });
    expect(r).toMatchObject({ ok: false, attempts: 0 });
  });
});

describe("webhook delivery", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  const serve = async (statuses: number[]) => {
    const received: { headers: IncomingMessage["headers"]; body: string }[] = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.statusCode = statuses[Math.min(received.length - 1, statuses.length - 1)];
        res.end();
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/hook`, received };
  };

  it("signs the JSON body with HMAC-SHA256", async () => {
    const { url, received } = await serve([200]);
    const r = await sendWebhook(url, "topsecret", { hello: "world" }, { allowPrivate: true, backoffMs: [] });
    expect(r).toEqual({ ok: true, attempts: 1, status: 200 });
    const [req] = received;
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body)).toEqual({ hello: "world" });
    const ts = Number(req.headers[TIMESTAMP_HEADER.toLowerCase()]);
    expect(req.headers[SIGNATURE_HEADER.toLowerCase()]).toBe(signPayload("topsecret", ts, req.body));
  });

  it("retries 5xx and 429 with backoff, then succeeds", async () => {
    const { url, received } = await serve([500, 429, 200]);
    const r = await sendWebhook(url, "s", {}, { allowPrivate: true, backoffMs: [5, 5, 5] });
    expect(r).toEqual({ ok: true, attempts: 3, status: 200 });
    expect(received).toHaveLength(3);
  });

  it("keeps the HTTP status of a failure", async () => {
    const { url } = await serve([404]);
    const r = await sendWebhook(url, "s", {}, { allowPrivate: true, backoffMs: [] });
    expect(r).toEqual({ ok: false, attempts: 1, status: 404, error: "HTTP 404" });
  });

  it("sends a JSON message as application/json and any other message as text/plain, both signed", async () => {
    const { url, received } = await serve([204, 200]);
    const json = messageBody(' {"symbol":"BTCUSDT","price":64250.5} ');
    expect(json.contentType).toBe("application/json");
    expect(await sendWebhookBody(url, "k", json, { allowPrivate: true, backoffMs: [] })).toEqual({ ok: true, attempts: 1, status: 204 });
    const text = messageBody("BTCUSDT broke out at 64,250.5");
    expect(text.contentType).toBe("text/plain; charset=utf-8");
    await sendWebhookBody(url, "k", text, { allowPrivate: true, backoffMs: [] });

    expect(received[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(received[0].body)).toEqual({ symbol: "BTCUSDT", price: 64250.5 });
    expect(received[1].headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(received[1].body).toBe("BTCUSDT broke out at 64,250.5");
    for (const r of received) {
      const ts = Number(r.headers[TIMESTAMP_HEADER.toLowerCase()]);
      expect(r.headers[SIGNATURE_HEADER.toLowerCase()]).toBe(signPayload("k", ts, r.body));
    }
  });

  it("treats only JSON objects and arrays as JSON", () => {
    expect(isJsonText("[1,2]")).toBe(true);
    expect(isJsonText("{bad json}")).toBe(false);
    expect(isJsonText("42")).toBe(false);
    expect(isJsonText('"text"')).toBe(false);
  });

  it("does not retry other 4xx or follow redirects", async () => {
    const { url, received } = await serve([302]);
    const r = await sendWebhook(url, "s", {}, { allowPrivate: true, backoffMs: [5, 5] });
    expect(r).toMatchObject({ ok: false, attempts: 1, error: "HTTP 302" });
    expect(received).toHaveLength(1);
  });

  it("gives up after the last retry", async () => {
    const { url } = await serve([503]);
    const r = await sendWebhook(url, "s", {}, { allowPrivate: true, backoffMs: [5] });
    expect(r).toMatchObject({ ok: false, attempts: 2, error: "HTTP 503" });
  });
});
