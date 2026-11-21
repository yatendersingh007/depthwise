import { describe, expect, it } from "vitest";
import { SHORTCUTS_KEY, shortcutSections } from "./shortcuts";
import { ALERT_KEY, TOOLS, shortcutLabel } from "./tools";

describe("keyboard shortcuts sheet", () => {
  const sections = shortcutSections();
  const rows = sections.flatMap((s) => s.rows);

  it("lists the alert shortcut with the crosshair price", () => {
    const alerts = sections.find((s) => s.title === "Alerts");
    const row = alerts?.rows.find((r) => r.keys === shortcutLabel(ALERT_KEY));
    expect(row?.action).toMatch(/crosshair/i);
    expect(alerts?.rows.some((r) => /right-click/i.test(r.keys))).toBe(true);
  });

  it("lists every tool binding, from the live keymap", () => {
    for (const t of TOOLS) if (t.key) expect(rows).toContainEqual({ keys: shortcutLabel(t.key), action: t.label });
  });

  it("has no chord bound to two actions and lists its own key", () => {
    const chords = rows.map((r) => r.keys).filter((k) => /^(Alt|Ctrl)\+/.test(k));
    expect(new Set(chords).size).toBe(chords.length);
    expect(rows.some((r) => r.keys === SHORTCUTS_KEY)).toBe(true);
  });
});
