import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveJwtSecret } from "./secret.js";

describe("resolveJwtSecret", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), "jwt-secret-"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("refuses a short secret in production", () => {
    const short = "x".repeat(20);
    expect(() => resolveJwtSecret({ envSecret: short, dataDir, isProd: true })).toThrow(/shorter than 32 characters/);
    expect(vi.mocked(console.warn)).not.toHaveBeenCalled();
  });

  it("warns and keeps a short secret outside production", () => {
    const short = "x".repeat(20);
    expect(resolveJwtSecret({ envSecret: short, dataDir, isProd: false })).toBe(short);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn).mock.calls[0][0]).toMatch(/shorter than 32 characters/);
  });

  it("returns a 48-character secret without complaint", () => {
    const strong = "s".repeat(48);
    expect(resolveJwtSecret({ envSecret: strong, dataDir, isProd: true })).toBe(strong);
    expect(vi.mocked(console.warn)).not.toHaveBeenCalled();
  });

  it("treats 32 characters as the minimum: 31 is refused, 32 is accepted in production", () => {
    expect(() => resolveJwtSecret({ envSecret: "y".repeat(31), dataDir, isProd: true })).toThrow(/shorter than 32/);
    const minimal = "z".repeat(32);
    expect(resolveJwtSecret({ envSecret: minimal, dataDir, isProd: true })).toBe(minimal);
  });
});
