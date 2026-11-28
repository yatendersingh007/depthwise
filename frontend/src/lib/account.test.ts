import { afterEach, describe, expect, it, vi } from "vitest";

const DEFAULTS = { sound: true, quietHours: { enabled: false, start: "22:00", end: "07:00" } };

async function load(stored?: string) {
  vi.resetModules();
  const map = new Map<string, string>();
  if (stored !== undefined) map.set("tradeview:notification-prefs", stored);
  vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
  vi.stubGlobal("window", new EventTarget());
  vi.doMock("./cloudSync", () => ({ onRemoteStateApplied: () => () => {} }));
  return await import("./account");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("./cloudSync");
});

describe("parseNotificationPrefs", () => {
  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 7],
    ["wrong-typed fields", { sound: "yes", quietHours: "always" }],
    ["wrong-typed quiet hours", { quietHours: { enabled: "yes", start: 5 } }],
    ["bad times", { quietHours: { start: "7pm", end: "25" } }],
  ])("falls back to the defaults for %s", async (_name, raw) => {
    const { parseNotificationPrefs } = await load();
    expect(parseNotificationPrefs(raw)).toEqual(DEFAULTS);
  });

  it("takes valid fields and ignores stray keys", async () => {
    const { parseNotificationPrefs } = await load();
    const out = parseNotificationPrefs({ sound: false, quietHours: { enabled: true, start: "23:30", end: "06:15" }, "0": "x" });
    expect(out).toEqual({ sound: false, quietHours: { enabled: true, start: "23:30", end: "06:15" } });
  });

  it("keeps valid fields next to invalid ones", async () => {
    const { parseNotificationPrefs } = await load();
    expect(parseNotificationPrefs({ sound: false, quietHours: { enabled: true, start: 5, end: "08:00" } })).toEqual({
      sound: false,
      quietHours: { enabled: true, start: "22:00", end: "08:00" },
    });
  });
});

describe("getNotificationPrefs", () => {
  it.each(["null", "7", '"x"', "[]"])("returns the defaults when the stored value is %s", async (raw) => {
    const { getNotificationPrefs } = await load(raw);
    expect(getNotificationPrefs()).toEqual(DEFAULTS);
  });
});
