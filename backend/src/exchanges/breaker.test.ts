import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRetryAfter, VenueBreaker } from "./breaker.js";
import { getJson, UpstreamError } from "./http.js";

const headers = (h: Record<string, string> = {}) => new Headers(h);

describe("parseRetryAfter", () => {
  it("reads delta-seconds and HTTP dates", () => {
    expect(parseRetryAfter("30", 0)).toBe(30_000);
    expect(parseRetryAfter(new Date(90_000).toUTCString(), 0)).toBe(90_000);
    expect(parseRetryAfter("soon", 0)).toBeNull();
    expect(parseRetryAfter(null, 0)).toBeNull();
  });
});

describe("VenueBreaker", () => {
  it("opens on 429 for Retry-After, then closes", () => {
    let now = 1_000_000;
    const b = new VenueBreaker("Bybit", () => now);
    expect(b.blockedFor()).toBe(0);
    b.record(429, headers({ "retry-after": "10" }));
    expect(b.blockedFor()).toBe(10_000);
    now += 10_000;
    expect(b.blockedFor()).toBe(0);
  });

  it("falls back to a long cooldown on 418 without Retry-After", () => {
    const b = new VenueBreaker("Binance", () => 0);
    b.record(418, headers());
    expect(b.blockedFor()).toBe(5 * 60_000);
  });

  it("refuses new calls above 80% of the minute weight budget until the minute rolls over", () => {
    let now = 60_000 * 100 + 15_000;
    const b = new VenueBreaker("Binance", () => now);
    b.record(200, headers({ "x-mbx-used-weight-1m": "4700" }));
    expect(b.blockedFor()).toBe(0);
    b.record(200, headers({ "x-mbx-used-weight-1m": "4800" }));
    expect(b.blockedFor()).toBe(45_000);
    b.record(200, headers({ "x-mbx-used-weight-1m": "100" })); // late, out-of-order response
    expect(b.blockedFor()).toBe(45_000);
    now += 45_000;
    expect(b.blockedFor()).toBe(0);
  });
});

describe("getJson throttling", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not retry a 429 and fails fast with a 503 while the venue cools down", async () => {
    const fetchMock = vi.fn(async () => new Response("slow down", { status: 429, headers: { "retry-after": "60" } }));
    vi.stubGlobal("fetch", fetchMock);
    const venue = "TestVenue429";
    const first = await getJson(venue, "https://example.test/a").catch((e: unknown) => e);
    expect(first).toBeInstanceOf(UpstreamError);
    expect((first as UpstreamError).status).toBe(503);
    expect((first as UpstreamError).retryAfterMs).toBeGreaterThan(59_000);
    const second = await getJson(venue, "https://example.test/b").catch((e: unknown) => e);
    expect((second as UpstreamError).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("turns a 200 that is not JSON into a readable 502, and still parses JSON", async () => {
    const venue = "TestVenueHtml";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>oops</html>", { status: 200 })));
    const err = await getJson(venue, "https://example.test/html").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).status).toBe(502);
    expect((err as UpstreamError).message).toContain("could not read");
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"a":1}', { status: 200 })));
    await expect(getJson(venue, "https://example.test/json")).resolves.toEqual({ a: 1 });
  });
});
