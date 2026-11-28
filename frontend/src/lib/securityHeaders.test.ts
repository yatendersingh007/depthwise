import { describe, expect, it } from "vitest";
import { SECURITY_HEADERS } from "./securityHeaders";

const byKey = (key: string) => SECURITY_HEADERS.filter((h) => h.key === key);

describe("security headers", () => {
  it("sends nosniff, the referrer policy and the permissions policy with exactly these values", () => {
    expect(byKey("X-Content-Type-Options")).toEqual([{ key: "X-Content-Type-Options", value: "nosniff" }]);
    expect(byKey("Referrer-Policy")).toEqual([{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }]);
    expect(byKey("Permissions-Policy")).toEqual([
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ]);
  });

  it("has no Strict-Transport-Security entry (owner decision pending)", () => {
    expect(SECURITY_HEADERS.some((h) => h.key.toLowerCase() === "strict-transport-security")).toBe(false);
  });
});
