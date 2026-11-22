import { describe, expect, it, vi } from "vitest";
import { ANTHROPIC_KEY_RE, deleteByok, onByokChange, saveByok } from "./api";

describe("own Anthropic key (BYOK) helpers", () => {
  it("accepts only full Anthropic keys, like the server", () => {
    expect(ANTHROPIC_KEY_RE.test("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789_-AB")).toBe(true);
    expect(ANTHROPIC_KEY_RE.test("sk-ant-short")).toBe(false);
    expect(ANTHROPIC_KEY_RE.test("sk-proj-abcdefghijklmnopqrstuvwxyz0123")).toBe(false);
    expect(ANTHROPIC_KEY_RE.test(" sk-ant-api03-abcdefghijklmnopqrstuvwxyz")).toBe(false);
  });

  it("tells the analyst panel when a key is saved or removed, never on a failed save", async () => {
    const fn = vi.fn();
    const off = onByokChange(fn);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PUT" && String(init.body).includes("bad")
        ? new Response(JSON.stringify({ error: "Anthropic rejected this key (HTTP 401).", code: "byok_rejected" }), { status: 422 })
        : init?.method === "DELETE"
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ present: true, last4: "abcd" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await saveByok("sk-ant-api03-good");
      expect(fn).toHaveBeenCalledTimes(1);
      await expect(saveByok("sk-ant-api03-bad")).rejects.toMatchObject({ status: 422, message: expect.stringContaining("HTTP 401") });
      expect(fn).toHaveBeenCalledTimes(1);
      await deleteByok();
      expect(fn).toHaveBeenCalledTimes(2);
      off();
      await deleteByok();
      expect(fn).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
