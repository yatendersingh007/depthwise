import { describe, expect, it } from "vitest";
import { base32Decode, hotp, isBase32Secret, totp } from "./totp.js";

// RFC 6238 Appendix B: SHA-1 seed "12345678901234567890", 8 digits, 30 s steps.
const RFC_KEY = Buffer.from("12345678901234567890", "ascii");
const VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP (RFC 6238)", () => {
  it.each(VECTORS)("matches the RFC 6238 SHA-1 vector at T=%i", (t, code) => {
    expect(totp(RFC_KEY, t * 1000, { digits: 8 })).toBe(code);
  });

  it("matches the RFC 4226 HOTP vectors", () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    expect(expected.map((_, i) => hotp(RFC_KEY, i))).toEqual(expected);
  });

  it("decodes base32 secrets as people paste them (spaces, lower case, padding)", () => {
    // "12345678901234567890" in base32.
    expect(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")).toEqual(RFC_KEY);
    expect(base32Decode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq")).toEqual(RFC_KEY);
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000)).toBe("287082"); // the 6-digit code Dhan takes
    expect(() => base32Decode("NOT-BASE32-1!")).toThrow("not valid base32");
    expect(isBase32Secret("JBSWY3DPEHPK3PXP")).toBe(true);
    expect(isBase32Secret("123456")).toBe(false);
  });
});
