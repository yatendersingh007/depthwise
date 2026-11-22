import { createHmac, timingSafeEqual } from "node:crypto";

/** Hex HMAC-SHA256 of `data` with `secret`. */
export const hmacHex = (secret: string, data: string | Buffer) => createHmac("sha256", secret).update(data).digest("hex");

/**
 * Constant-time comparison of a computed hex digest with one from a request. Anything that is not a
 * same-length hex string is a mismatch (never an exception).
 */
export function safeEqualHex(expected: string, given: unknown): boolean {
  if (typeof given !== "string" || !/^[0-9a-f]+$/i.test(given) || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(given.toLowerCase(), "hex"));
}

/** A single header value (Node gives arrays for repeated headers; those are rejected). */
export function headerValue(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}
